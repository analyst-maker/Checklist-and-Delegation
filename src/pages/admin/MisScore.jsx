"use client"

import { useState, useEffect, useCallback, useMemo } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { ArrowLeft, Download, FileText, RefreshCw, Search, Calendar, Eye, X, CheckCircle2, AlertTriangle, Clock } from "lucide-react"
import jsPDF from "jspdf"
import autoTable from "jspdf-autotable"
import AdminLayout from "../../components/layout/AdminLayout.jsx"
import { supabase } from "../../lib/supabaseClient"

// Parse DD/MM/YYYY[ HH:MM[:SS]] or YYYY-MM-DD into local Date (midnight if no time).
const parseDateTimeParts = (str) => {
  if (!str || typeof str !== "string") return null
  const clean = str.trim()
  if (!clean) return null

  // Handle DD/MM/YYYY or D/M/YYYY with optional time (24h or 12h am/pm)
  const dmy = clean.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i
  )
  if (dmy) {
    const day = parseInt(dmy[1], 10)
    const month = parseInt(dmy[2], 10) - 1
    const year = parseInt(dmy[3], 10)
    let hours = dmy[4] !== undefined ? parseInt(dmy[4], 10) : 18
    let mins = dmy[5] !== undefined ? parseInt(dmy[5], 10) : 0
    const secs = dmy[6] !== undefined ? parseInt(dmy[6], 10) : 0
    const mer = dmy[7] ? dmy[7].toLowerCase() : null
    if (mer === "pm" && hours < 12) hours += 12
    if (mer === "am" && hours === 12) hours = 0
    const dateOnly = new Date(year, month, day, 0, 0, 0, 0)
    const dateTime = new Date(year, month, day, hours, mins, secs, 0)
    if (isNaN(dateOnly.getTime())) return null
    return { dateOnly, dateTime }
  }

  // Handle YYYY-MM-DD[THH:MM:SS]
  const ymd = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/)
  if (ymd) {
    const year = parseInt(ymd[1], 10)
    const month = parseInt(ymd[2], 10) - 1
    const day = parseInt(ymd[3], 10)
    const hours = ymd[4] !== undefined ? parseInt(ymd[4], 10) : 18
    const mins = ymd[5] !== undefined ? parseInt(ymd[5], 10) : 0
    const secs = ymd[6] !== undefined ? parseInt(ymd[6], 10) : 0
    const dateOnly = new Date(year, month, day, 0, 0, 0, 0)
    const dateTime = new Date(year, month, day, hours, mins, secs, 0)
    if (isNaN(dateOnly.getTime())) return null
    return { dateOnly, dateTime }
  }

  return null
}

const toISODate = (d) => {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

const formatDisplayDate = (isoStr) => {
  if (!isoStr) return "—"
  const parts = isoStr.split("-")
  if (parts.length !== 3) return isoStr
  const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10))
  if (isNaN(d.getTime())) return isoStr
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  return `${d.getDate()}-${months[d.getMonth()]}-${d.getFullYear()}`
}

const isEmpty = (v) => v === null || v === undefined || String(v).trim() === ""

const normalizeName = (name) => String(name || "").trim().replace(/\s+/g, " ")

// Build the same 4 Monday–Saturday week buckets as Dashboard.jsx
const getLast4Weeks = () => {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const currentMonday = new Date(today)
  const dayOfWeek = today.getDay()
  currentMonday.setDate(currentMonday.getDate() - (dayOfWeek === 0 ? 6 : dayOfWeek - 1))
  const windowStart = new Date(currentMonday)
  windowStart.setDate(windowStart.getDate() - 21)

  return [0, 1, 2, 3].map((i) => {
    const start = new Date(windowStart)
    start.setDate(start.getDate() + i * 7)
    const end = new Date(start)
    end.setDate(end.getDate() + 5)
    return {
      label: i === 3 ? "This Week" : `Week ${i + 1}`,
      startISO: toISODate(start),
      endISO: toISODate(end),
    }
  })
}

export default function MisScore() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const weekPresets = useMemo(() => getLast4Weeks(), [])
  const defaultWeek = weekPresets[3]

  const [startDate, setStartDate] = useState(
    searchParams.get("start") || defaultWeek.startISO
  )
  const [endDate, setEndDate] = useState(
    searchParams.get("end") || defaultWeek.endISO
  )
  const [source, setSource] = useState("checklist") // 'checklist' | 'delegation'
  const [workTypeFilter, setWorkTypeFilter] = useState("") // '' | 'Task' | 'Meeting' | 'Report'
  const [departmentFilter, setDepartmentFilter] = useState("") // '' = All Departments
  const [searchTerm, setSearchTerm] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [rawTasks, setRawTasks] = useState([])
  const [userDesignations, setUserDesignations] = useState({})
  const [selectedEmployeeName, setSelectedEmployeeName] = useState(null)
  const [selectedWorkTypeForEye, setSelectedWorkTypeForEye] = useState(null)

  const fetchData = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const table = source === "delegation" ? "Delegation" : "Checklist"

      // Fetch Whatsapp users for Designation/Department & full employee list
      const { data: waData } = await supabase
        .from("Whatsapp")
        .select("Username, Department, Role")

      const desigMap = {}
      ;(waData || []).forEach((u) => {
        const key = normalizeName(u.Username).toLowerCase()
        if (!key || key === "admin") return
        const role = String(u.Role || "").trim().toLowerCase()
        if (role === "in active" || role === "inactive" || role === "deleted") return
        desigMap[key] = {
          displayName: normalizeName(u.Username),
          designation: String(u.Department || "").trim(),
        }
      })
      setUserDesignations(desigMap)

      // Fetch all tasks in 1000-row pages
      let allRows = []
      let from = 0
      const pageSize = 1000
      while (true) {
        const { data, error: sbErr } = await supabase
          .from(table)
          .select("*")
          .order("Task ID", { ascending: false })
          .range(from, from + pageSize - 1)
        if (sbErr) throw sbErr
        if (!data || data.length === 0) break
        allRows = allRows.concat(data)
        if (data.length < pageSize) break
        from += pageSize
      }

      setRawTasks(allRows)
    } catch (err) {
      console.error("Error loading MIS score data:", err)
      setError(err.message || "Failed to load MIS score data")
    } finally {
      setLoading(false)
    }
  }, [source])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  const handleSelectWeekPreset = (w) => {
    setStartDate(w.startISO)
    setEndDate(w.endISO)
    setSearchParams({ start: w.startISO, end: w.endISO, label: w.label })
  }

  const misRows = useMemo(() => {
    const effectiveStart = startDate || endDate
    const effectiveEnd = endDate || startDate
    if (!effectiveStart || !effectiveEnd) return []

    const [normStart, normEnd] =
      effectiveStart <= effectiveEnd
        ? [effectiveStart, effectiveEnd]
        : [effectiveEnd, effectiveStart]

    const sParts = normStart.split("-")
    const eParts = normEnd.split("-")
    const rangeStart = new Date(
      parseInt(sParts[0], 10),
      parseInt(sParts[1], 10) - 1,
      parseInt(sParts[2], 10),
      0, 0, 0, 0
    )
    const rangeEnd = new Date(
      parseInt(eParts[0], 10),
      parseInt(eParts[1], 10) - 1,
      parseInt(eParts[2], 10),
      23, 59, 59, 999
    )

    const empMap = new Map()

    const ensureEmp = (rawName, deptFallback = "") => {
      const clean = normalizeName(rawName)
      const key = clean.toLowerCase()
      if (!key) return null
      if (!empMap.has(key)) {
        const waInfo = userDesignations[key]
        empMap.set(key, {
          name: waInfo ? waInfo.displayName : clean,
          designation: (waInfo && waInfo.designation) || deptFallback || "",
          totalTarget: 0,
          totalWeekTarget: 0,
          actualWeekDone: 0,
          actualWorkDoneOnTime: 0,
          tillDatePending: 0,
          taskList: [],
        })
      } else if (!empMap.get(key).designation && deptFallback) {
        empMap.get(key).designation = deptFallback
      }
      return empMap.get(key)
    }

    rawTasks.forEach((r) => {
      const name = normalizeName(r["Name"])
      if (!name) return
      const startParsed = parseDateTimeParts(String(r["Task Start Date"] || ""))
      if (!startParsed) return

      const taskDay = startParsed.dateOnly
      if (taskDay > rangeEnd) return // Future tasks beyond Date End are not in target

      const emp = ensureEmp(name, String(r["Department"] || "").trim())
      if (!emp) return

      const isCompleted = !isEmpty(r["Actual"])
      const actualParsed = isCompleted ? parseDateTimeParts(String(r["Actual"])) : null
      const inSelectedWeek = taskDay >= rangeStart && taskDay <= rangeEnd
      const workTypeRaw = String(r["Work Type"] || "Task").trim() || "Task"
      const workTypeNorm =
        workTypeRaw.toLowerCase() === "meeting"
          ? "Meeting"
          : workTypeRaw.toLowerCase() === "report"
          ? "Report"
          : "Task"

      if (source === "checklist" && workTypeFilter && workTypeNorm !== workTypeFilter) {
        return
      }

      const pushTaskItem = (isOnTime, isDelayed, isPendingItem) => {
        emp.taskList.push({
          id: String(r["Task ID"] ?? ""),
          department: String(r["Department"] || r["Firm"] || "").trim(),
          givenBy: String(r["Given By"] || r["Give By"] || "").trim(),
          description: String(r["Tast Descriptions"] || r["Task Description"] || "Untitled Task").trim(),
          workType: workTypeNorm,
          freq: String(r["Freq"] || r["Frequency"] || "").trim(),
          startDateStr: String(r["Task Start Date"] || "").trim(),
          actualStr: String(r["Actual"] || "").trim(),
          remarks: String(r["Remarks"] || "").trim(),
          inSelectedWeek,
          isCompleted,
          isOnTime,
          isDelayed,
          isPending: isPendingItem,
        })
      }

      if (inSelectedWeek) {
        emp.totalWeekTarget += 1
        emp.totalTarget += 1
        if (isCompleted) {
          emp.actualWeekDone += 1
          const onTime = Boolean(actualParsed && actualParsed.dateTime <= startParsed.dateTime)
          if (onTime) emp.actualWorkDoneOnTime += 1
          pushTaskItem(onTime, !onTime, false)
        } else {
          emp.tillDatePending += 1
          pushTaskItem(false, false, true)
        }
      } else {
        // Prior tasks (before Date Start): count in Total Target if pending OR completed during this week
        const completedInWeek =
          isCompleted &&
          actualParsed &&
          actualParsed.dateOnly >= rangeStart &&
          actualParsed.dateOnly <= rangeEnd

        if (!isCompleted) {
          emp.totalTarget += 1
          emp.tillDatePending += 1
          pushTaskItem(false, false, true)
        } else if (completedInWeek) {
          emp.totalTarget += 1
          emp.actualWeekDone += 1
          const onTime = actualParsed.dateTime <= startParsed.dateTime
          if (onTime) emp.actualWorkDoneOnTime += 1
          pushTaskItem(onTime, !onTime, false)
        }
      }
    })

    const dateStartLabel = formatDisplayDate(normStart)
    const dateEndLabel = formatDisplayDate(normEnd)

    return Array.from(empMap.values())
      .filter((e) => e.totalTarget > 0 || e.tillDatePending > 0)
      .filter((e) =>
        departmentFilter
          ? e.designation.toLowerCase() === departmentFilter.toLowerCase()
          : true
      )
      .filter((e) =>
        searchTerm
          ? e.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
            e.designation.toLowerCase().includes(searchTerm.toLowerCase())
          : true
      )
      .map((e) => {
        const workNotDoneOnTime = Math.max(0, e.actualWeekDone - e.actualWorkDoneOnTime)
        const pctNotDoneOnTime =
          e.actualWeekDone > 0
            ? `-${((workNotDoneOnTime / e.actualWeekDone) * 100).toFixed(2).replace(/\.00$/, "")}%`
            : "0%"
        const workNotDone = Math.max(0, e.totalTarget - e.actualWeekDone)
        const pctWorkNotDone =
          e.totalTarget > 0
            ? `-${((workNotDone / e.totalTarget) * 100).toFixed(2).replace(/\.00$/, "")}%`
            : "0%"
        const weekPending = Math.max(0, e.totalWeekTarget - e.actualWeekDone)

        return {
          dateStart: dateStartLabel,
          dateEnd: dateEndLabel,
          name: e.name,
          designation: e.designation,
          totalTarget: e.totalTarget,
          totalWeekTarget: e.totalWeekTarget,
          actualWeekDone: e.actualWeekDone,
          actualWorkDoneOnTime: e.actualWorkDoneOnTime,
          workNotDoneOnTime,
          pctNotDoneOnTime: workNotDoneOnTime === 0 ? "0%" : pctNotDoneOnTime,
          workNotDone,
          pctWorkNotDone: workNotDone === 0 ? "0%" : pctWorkNotDone,
          weekPending,
          tillDatePending: e.tillDatePending,
          taskList: e.taskList,
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [rawTasks, userDesignations, startDate, endDate, searchTerm, source, workTypeFilter, departmentFilter])

  const departmentOptions = useMemo(() => {
    const map = new Map()
    Object.values(userDesignations).forEach((u) => {
      const d = String(u.designation || "").trim()
      if (d && !map.has(d.toLowerCase())) map.set(d.toLowerCase(), d)
    })
    rawTasks.forEach((r) => {
      const d = String(r["Department"] || "").trim()
      if (d && !map.has(d.toLowerCase())) map.set(d.toLowerCase(), d)
    })
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b))
  }, [userDesignations, rawTasks])

  const selectedEmployee = useMemo(
    () => misRows.find((r) => r.name === selectedEmployeeName) || null,
    [misRows, selectedEmployeeName]
  )

  const workTypeBreakdown = useMemo(() => {
    if (!selectedEmployee) return []
    const types = ["Task", "Report", "Meeting"]
    return types.map((wt) => {
      const items = selectedEmployee.taskList.filter((t) => t.workType === wt)
      const target = items.length
      const done = items.filter((t) => t.isCompleted).length
      const onTime = items.filter((t) => t.isOnTime).length
      const late = Math.max(0, done - onTime)
      const pending = items.filter((t) => t.isPending).length
      const notDone = Math.max(0, target - done)
      const pctWorkDone = target > 0 ? `-${((notDone / target) * 100).toFixed(2)}%` : "0.00%"
      const pctWorkDoneOnTime =
        done > 0 ? `-${((late / done) * 100).toFixed(2)}%` : target > 0 ? "-100.00%" : "0.00%"

      return {
        workType: wt,
        target,
        achievement: done,
        onTime,
        late,
        pctWorkDone: notDone === 0 ? "0.00%" : pctWorkDone,
        pctWorkDoneOnTime: late === 0 && done > 0 ? "0.00%" : pctWorkDoneOnTime,
        pending,
        items,
      }
    })
  }, [selectedEmployee])

  const exportExcel = () => {
    if (misRows.length === 0) return
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`
    const headers = [
      "Date Start",
      "Date End",
      "Name",
      "Department",
      "Total Target",
      "Total Week Target",
      "Actual Week Done",
      "Actual Work Done On Time",
      "Work Not Done On Time",
      "% Work Not Done On Time",
      "Work Not Done",
      "% Work Not Done",
      "Week Pending",
      "Till Date Pending",
    ]
    const csv = [
      headers.map(esc).join(","),
      ...misRows.map((r) =>
        [
          r.dateStart,
          r.dateEnd,
          r.name,
          r.designation,
          r.totalTarget,
          r.totalWeekTarget,
          r.actualWeekDone,
          r.actualWorkDoneOnTime,
          r.workNotDoneOnTime,
          r.pctNotDoneOnTime,
          r.workNotDone,
          r.pctWorkNotDone,
          r.weekPending,
          r.tillDatePending,
        ]
          .map(esc)
          .join(",")
      ),
    ].join("\n")

    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `MIS-Score-${startDate}-to-${endDate}.csv`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const exportPdf = () => {
    if (misRows.length === 0) return
    const doc = new jsPDF({ orientation: "landscape" })
    doc.setFontSize(14)
    doc.text(`MIS Score Report (${formatDisplayDate(startDate)} to ${formatDisplayDate(endDate)})`, 14, 15)
    autoTable(doc, {
      startY: 22,
      head: [
        [
          "Date Start",
          "Date End",
          "Name",
          "Department",
          "Total Target",
          "Total Week Target",
          "Actual Week Done",
          "Actual Work Done On Time",
          "Work Not Done On Time",
          "% Work Not Done On Time",
          "Work Not Done",
          "% Work Not Done",
          "Week Pending",
          "Till Date Pending",
        ],
      ],
      body: misRows.map((r) => [
        r.dateStart,
        r.dateEnd,
        r.name,
        r.designation,
        r.totalTarget,
        r.totalWeekTarget,
        r.actualWeekDone,
        r.actualWorkDoneOnTime,
        r.workNotDoneOnTime,
        r.pctNotDoneOnTime,
        r.workNotDone,
        r.pctWorkNotDone,
        r.weekPending,
        r.tillDatePending,
      ]),
      styles: { fontSize: 6.5, halign: "center", cellPadding: 1.5, lineColor: [148, 163, 184], lineWidth: 0.1 },
      headStyles: { fillColor: [115, 138, 150], textColor: [255, 255, 255], fontStyle: "bold" },
      columnStyles: { 2: { halign: "left" }, 3: { halign: "left" } },
      didParseCell: (data) => {
        const col = data.column.index
        if (data.section === "head") {
          if (col === 4 || col === 5) {
            data.cell.styles.fillColor = [147, 197, 253]
            data.cell.styles.textColor = [15, 23, 42]
          } else if (col === 6 || col === 7) {
            data.cell.styles.fillColor = [167, 243, 208]
            data.cell.styles.textColor = [15, 23, 42]
          } else if (col === 8 || col === 9) {
            data.cell.styles.fillColor = [254, 240, 138]
            data.cell.styles.textColor = [15, 23, 42]
          } else if (col === 10 || col === 11) {
            data.cell.styles.fillColor = [229, 140, 138]
            data.cell.styles.textColor = [15, 23, 42]
          } else if (col === 12) {
            data.cell.styles.fillColor = [254, 205, 211]
            data.cell.styles.textColor = [15, 23, 42]
          } else if (col === 13) {
            data.cell.styles.fillColor = [239, 68, 68]
            data.cell.styles.textColor = [255, 255, 255]
          }
        } else if (data.section === "body") {
          if (col === 4 || col === 5) data.cell.styles.fillColor = [158, 197, 235]
          else if (col === 6 || col === 7) data.cell.styles.fillColor = [182, 223, 176]
          else if (col === 8 || col === 9) data.cell.styles.fillColor = [255, 255, 0]
          else if (col === 10 || col === 11) data.cell.styles.fillColor = [230, 152, 150]
          else if (col === 12 || col === 13) data.cell.styles.fillColor = [249, 219, 220]
        }
      },
    })
    doc.save(`MIS-Score-${startDate}-to-${endDate}.pdf`)
  }

  return (
    <AdminLayout>
      <div className="space-y-3 pb-10">
        {/* Top Bar */}
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2.5">
            <button
              onClick={() => navigate("/dashboard/admin")}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-purple-200 text-purple-700 text-xs sm:text-sm font-semibold hover:bg-purple-50 shadow-sm transition-all"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </button>
            <div>
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-purple-700 leading-tight">
                MIS Score Report
              </h1>
              <p className="text-xs text-slate-500">
                All employees weekly target, on-time &amp; pending performance
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-xl bg-slate-100 p-1">
              {["checklist", "delegation"].map((key) => (
                <button
                  key={key}
                  onClick={() => setSource(key)}
                  className={`px-3 py-1.5 text-xs sm:text-sm font-semibold rounded-lg transition-all ${
                    source === key
                      ? "bg-slate-800 text-white shadow-sm"
                      : "text-slate-600 hover:bg-white/70"
                  }`}
                >
                  {key === "checklist" ? "Checklist" : "Delegation"}
                </button>
              ))}
            </div>

            <button
              onClick={fetchData}
              disabled={loading}
              className="hidden sm:flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-purple-200 text-purple-700 text-xs sm:text-sm font-semibold hover:bg-purple-50 disabled:opacity-50 shadow-sm"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>

            <button
              onClick={exportPdf}
              disabled={loading || misRows.length === 0}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-purple-600 text-white text-xs sm:text-sm font-semibold hover:bg-purple-700 disabled:opacity-50 shadow-sm"
            >
              <FileText className="h-4 w-4" />
              PDF
            </button>

            <button
              onClick={exportExcel}
              disabled={loading || misRows.length === 0}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs sm:text-sm font-semibold hover:bg-emerald-700 disabled:opacity-50 shadow-sm"
            >
              <Download className="h-4 w-4" />
              Excel
            </button>
          </div>
        </div>

        {/* Week Selector + Date Range + Search */}
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between rounded-2xl bg-white/80 border border-purple-100 p-3 shadow-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            {weekPresets.map((w) => {
              const active = startDate === w.startISO && endDate === w.endISO
              return (
                <button
                  key={w.label}
                  onClick={() => handleSelectWeekPreset(w)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all border ${
                    active
                      ? "bg-purple-600 text-white border-purple-600 shadow-sm"
                      : "bg-white text-slate-600 border-slate-200 hover:bg-purple-50"
                  }`}
                >
                  {w.label}
                </button>
              )
            })}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="grid grid-cols-[1fr_auto_1fr] sm:flex items-center gap-1.5 rounded-xl bg-white border border-slate-300 px-2.5 py-1.5 shadow-sm">
              <Calendar className="hidden sm:block h-3.5 w-3.5 text-purple-500 mr-1" />
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  const val = e.target.value
                  setStartDate(val)
                  const nextEnd = val && endDate && val > endDate ? val : endDate
                  if (nextEnd !== endDate) setEndDate(nextEnd)
                  setSearchParams({ start: val || nextEnd, end: nextEnd || val })
                }}
                className="w-full min-w-0 text-xs sm:text-sm font-medium text-slate-700 bg-transparent focus:outline-none cursor-pointer"
              />
              <span className="text-slate-400 text-xs font-bold">→</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => {
                  const val = e.target.value
                  setEndDate(val)
                  const nextStart = val && startDate && val < startDate ? val : startDate
                  if (nextStart !== startDate) setStartDate(nextStart)
                  setSearchParams({ start: nextStart || val, end: val || nextStart })
                }}
                className="w-full min-w-0 text-xs sm:text-sm font-medium text-slate-700 bg-transparent focus:outline-none cursor-pointer"
              />
            </div>

            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="w-full sm:w-auto sm:min-w-[160px] px-3 py-2 rounded-xl bg-white border border-slate-300 text-xs sm:text-sm font-medium text-slate-700 focus:outline-none focus:border-purple-500 cursor-pointer"
            >
              <option value="">All Departments</option>
              {departmentOptions.map((dept) => (
                <option key={dept} value={dept}>
                  {dept}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-purple-400" />
              <input
                type="text"
                placeholder="Search employee..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full sm:w-52 pl-9 pr-3 py-2 rounded-xl bg-white border border-slate-300 text-xs sm:text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-purple-500"
              />
            </div>
          </div>
        </div>

        {/* Work Type Radio Filter (Checklist mode) */}
        {source === "checklist" && (
          <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-white/80 border border-purple-100 px-3.5 py-2 shadow-sm">
            <span className="text-xs font-bold text-purple-700 mr-1">Work Type:</span>
            {[
              { value: "", label: "All" },
              { value: "Task", label: "Task" },
              { value: "Meeting", label: "Meeting" },
              { value: "Report", label: "Report" },
            ].map((opt) => (
              <label
                key={opt.label}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer border transition-colors ${
                  workTypeFilter === opt.value
                    ? "bg-purple-600 text-white border-purple-600 shadow-sm"
                    : "bg-white text-slate-700 border-purple-200 hover:bg-purple-50"
                }`}
              >
                <input
                  type="radio"
                  name="misWorkTypeFilter"
                  value={opt.value}
                  checked={workTypeFilter === opt.value}
                  onChange={() => setWorkTypeFilter(opt.value)}
                  className="sr-only"
                />
                <span
                  className={`w-2.5 h-2.5 rounded-full border ${
                    workTypeFilter === opt.value
                      ? "border-white bg-white"
                      : "border-purple-400"
                  }`}
                />
                {opt.label}
              </label>
            ))}
          </div>
        )}

        {error && (
          <div className="rounded-xl bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        )}

        {/* MIS Score Spreadsheet Table (matching screenshot color scheme) */}
        <div className="rounded-2xl bg-white border border-slate-300 shadow-md overflow-hidden">
          {loading ? (
            <div className="p-10 text-center text-sm font-medium text-slate-500">
              Loading MIS Score data...
            </div>
          ) : misRows.length === 0 ? (
            <div className="p-10 text-center text-sm font-medium text-slate-500">
              No tasks found for {formatDisplayDate(startDate)} – {formatDisplayDate(endDate)}.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[72vh] overflow-y-auto">
              <table className="min-w-full border-collapse text-xs sm:text-[13px]">
                <thead className="sticky top-0 z-20">
                  <tr className="font-bold text-center">
                    <th className="border border-slate-400 bg-[#738a96] text-white px-2.5 py-2 whitespace-nowrap">
                      Date Start
                    </th>
                    <th className="border border-slate-400 bg-[#738a96] text-white px-2.5 py-2 whitespace-nowrap">
                      Date End
                    </th>
                    <th className="border border-slate-400 bg-[#738a96] text-white px-3 py-2 whitespace-nowrap sticky left-0 z-30">
                      Name
                    </th>
                    <th className="border border-slate-400 bg-[#738a96] text-white px-2.5 py-2 whitespace-nowrap">
                      Department
                    </th>
                    <th className="border border-slate-400 bg-[#93c5fd] text-slate-900 px-2.5 py-2 whitespace-nowrap">
                      Total Target
                    </th>
                    <th className="border border-slate-400 bg-[#93c5fd] text-slate-900 px-2.5 py-2 whitespace-nowrap">
                      Total Week Target
                    </th>
                    <th className="border border-slate-400 bg-[#a7f3d0] text-slate-900 px-2.5 py-2 whitespace-nowrap">
                      Actual Week Done
                    </th>
                    <th className="border border-slate-400 bg-[#a7f3d0] text-slate-900 px-2.5 py-2 whitespace-nowrap">
                      Actual Work Done On Time
                    </th>
                    <th className="border border-slate-400 bg-[#fef08a] text-slate-900 px-2.5 py-2 whitespace-nowrap">
                      Work Not Done On Time
                    </th>
                    <th className="border border-slate-400 bg-[#fef08a] text-slate-900 px-2.5 py-2 whitespace-nowrap">
                      % Work Not Done On Time
                    </th>
                    <th className="border border-slate-400 bg-[#e58c8a] text-slate-900 px-2.5 py-2 whitespace-nowrap">
                      Work Not Done
                    </th>
                    <th className="border border-slate-400 bg-[#e58c8a] text-slate-900 px-2.5 py-2 whitespace-nowrap">
                      % Work Not Done
                    </th>
                    <th className="border border-slate-400 bg-[#fecdd3] text-slate-900 px-2.5 py-2 whitespace-nowrap">
                      Week Pending
                    </th>
                    <th className="border border-slate-400 bg-[#ef4444] text-white px-2.5 py-2 whitespace-nowrap">
                      Till Date Pending
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {misRows.map((row) => (
                    <tr key={row.name} className="text-center hover:brightness-95 transition-all">
                      <td className="border border-slate-300 bg-white px-2.5 py-1.5 whitespace-nowrap text-slate-800">
                        {row.dateStart}
                      </td>
                      <td className="border border-slate-300 bg-white px-2.5 py-1.5 whitespace-nowrap text-slate-800">
                        {row.dateEnd}
                      </td>
                      <td
                        onClick={() => {
                          setSelectedEmployeeName(row.name)
                          setSelectedWorkTypeForEye(null)
                        }}
                        title="Click to view Task / Report / Meeting breakdown"
                        className="border border-slate-300 bg-white px-3 py-1.5 whitespace-nowrap font-semibold text-purple-700 hover:text-purple-900 hover:bg-purple-50 text-left sticky left-0 z-10 cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="underline decoration-purple-300 underline-offset-2">{row.name}</span>
                          <Eye className="h-3.5 w-3.5 text-purple-500 shrink-0" />
                        </div>
                      </td>
                      <td className="border border-slate-300 bg-white px-2.5 py-1.5 whitespace-nowrap text-slate-700">
                        {row.designation || "—"}
                      </td>
                      <td className="border border-slate-300 bg-[#9ec5eb] px-2.5 py-1.5 font-medium text-slate-900 tabular-nums">
                        {row.totalTarget}
                      </td>
                      <td className="border border-slate-300 bg-[#9ec5eb] px-2.5 py-1.5 font-medium text-slate-900 tabular-nums">
                        {row.totalWeekTarget}
                      </td>
                      <td className="border border-slate-300 bg-[#b6dfb0] px-2.5 py-1.5 font-medium text-slate-900 tabular-nums">
                        {row.actualWeekDone}
                      </td>
                      <td className="border border-slate-300 bg-[#b6dfb0] px-2.5 py-1.5 font-medium text-slate-900 tabular-nums">
                        {row.actualWorkDoneOnTime}
                      </td>
                      <td className="border border-slate-300 bg-[#ffff00] px-2.5 py-1.5 font-medium text-slate-900 tabular-nums">
                        {row.workNotDoneOnTime}
                      </td>
                      <td className="border border-slate-300 bg-[#ffff00] px-2.5 py-1.5 font-medium text-slate-900 tabular-nums">
                        {row.pctNotDoneOnTime}
                      </td>
                      <td className="border border-slate-300 bg-[#e69896] px-2.5 py-1.5 font-medium text-slate-900 tabular-nums">
                        {row.workNotDone}
                      </td>
                      <td className="border border-slate-300 bg-[#e69896] px-2.5 py-1.5 font-medium text-slate-900 tabular-nums">
                        {row.pctWorkNotDone}
                      </td>
                      <td className="border border-slate-300 bg-[#f9dbdc] px-2.5 py-1.5 font-medium text-slate-900 tabular-nums">
                        {row.weekPending}
                      </td>
                      <td className="border border-slate-300 bg-[#f9dbdc] px-2.5 py-1.5 font-bold text-slate-900 tabular-nums">
                        {row.tillDatePending}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Employee MIS Breakdown Modal (clicking any Name) */}
        {selectedEmployee && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-6 backdrop-blur-sm"
            onClick={() => {
              setSelectedEmployeeName(null)
              setSelectedWorkTypeForEye(null)
            }}
          >
            <div
              className="w-full max-w-5xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white border border-slate-300 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Top Bar */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 bg-slate-50">
                <div>
                  <h2 className="text-base sm:text-lg font-bold text-slate-800">
                    {selectedEmployee.name} — MIS Score Breakdown
                  </h2>
                  <p className="text-xs text-slate-500">
                    Click the eye icon on any category to inspect individual tasks (delayed tasks are highlighted in red)
                  </p>
                </div>
                <button
                  onClick={() => {
                    setSelectedEmployeeName(null)
                    setSelectedWorkTypeForEye(null)
                  }}
                  className="rounded-full p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-800 transition-colors"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Screenshot-2 style Summary Header Strip */}
              <div className="overflow-x-auto p-3 sm:p-4">
                <table className="w-full border-collapse text-xs sm:text-sm text-center mb-4">
                  <thead>
                    <tr className="font-bold">
                      <th className="border border-slate-400 bg-[#52525b] text-white px-3 py-2">
                        {selectedEmployee.name}
                      </th>
                      <th className="border border-slate-400 bg-[#84cc16] text-white px-3 py-2">
                        {selectedEmployee.designation || "Department"}
                      </th>
                      <th className="border border-slate-400 bg-[#0000ff] text-white px-3 py-2">
                        Start Date
                      </th>
                      <th className="border border-slate-400 bg-[#0000ff] text-white px-3 py-2">
                        End Date
                      </th>
                      <th className="border border-slate-400 bg-[#fef3c7] text-slate-900 px-3 py-2">
                        Overall Score
                      </th>
                      <th className="border border-slate-400 bg-[#fef3c7] text-slate-900 px-3 py-2">
                        Overall Delay Score
                      </th>
                      <th className="border border-slate-400 bg-[#cbd5e1] text-slate-900 px-3 py-2">
                        Total Pending
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="font-semibold text-slate-900">
                      <td className="border border-slate-300 bg-white px-3 py-1.5">Employee</td>
                      <td className="border border-slate-300 bg-white px-3 py-1.5">
                        {selectedEmployee.designation || "—"}
                      </td>
                      <td className="border border-slate-300 bg-white px-3 py-1.5 whitespace-nowrap">
                        {selectedEmployee.dateStart}
                      </td>
                      <td className="border border-slate-300 bg-white px-3 py-1.5 whitespace-nowrap">
                        {selectedEmployee.dateEnd}
                      </td>
                      <td className="border border-slate-300 bg-white px-3 py-1.5 tabular-nums">
                        {selectedEmployee.pctWorkNotDone}
                      </td>
                      <td className="border border-slate-300 bg-white px-3 py-1.5 tabular-nums">
                        {selectedEmployee.pctNotDoneOnTime}
                      </td>
                      <td className="border border-slate-300 bg-white px-3 py-1.5 tabular-nums font-bold text-rose-600">
                        {selectedEmployee.tillDatePending}
                      </td>
                    </tr>
                  </tbody>
                </table>

                {/* Work Type Breakdown Table (Task / Report / Meeting + Eye icon) */}
                <table className="w-full border-collapse text-xs sm:text-sm text-center">
                  <thead>
                    <tr className="bg-[#738a96] text-white font-bold">
                      <th className="border border-slate-400 px-3 py-2 text-left">Work Type</th>
                      <th className="border border-slate-400 px-3 py-2">Target</th>
                      <th className="border border-slate-400 px-3 py-2">Total Achievement</th>
                      <th className="border border-slate-400 px-3 py-2">% Work Done</th>
                      <th className="border border-slate-400 px-3 py-2">% Work Done On Time</th>
                      <th className="border border-slate-400 px-3 py-2">All Pending Till Date</th>
                      <th className="border border-slate-400 px-3 py-2">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workTypeBreakdown.map((wt) => {
                      const isExpanded = selectedWorkTypeForEye === wt.workType
                      return (
                        <tr
                          key={wt.workType}
                          className={`transition-colors ${
                            isExpanded ? "bg-purple-50" : "bg-white hover:bg-slate-50"
                          }`}
                        >
                          <td className="border border-slate-300 px-3 py-2 text-left font-bold text-slate-800">
                            {wt.workType}
                          </td>
                          <td className="border border-slate-300 px-3 py-2 tabular-nums font-semibold">
                            {wt.target}
                          </td>
                          <td className="border border-slate-300 px-3 py-2 tabular-nums font-semibold text-emerald-700">
                            {wt.achievement}
                          </td>
                          <td className="border border-slate-300 px-3 py-2 tabular-nums">
                            {wt.pctWorkDone}
                          </td>
                          <td className="border border-slate-300 px-3 py-2 tabular-nums">
                            {wt.pctWorkDoneOnTime}
                          </td>
                          <td className="border border-slate-300 px-3 py-2 tabular-nums font-semibold text-rose-600">
                            {wt.pending}
                          </td>
                          <td className="border border-slate-300 px-3 py-2">
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedWorkTypeForEye(isExpanded ? null : wt.workType)
                              }
                              title={`View ${wt.workType} tasks (${wt.items.length})`}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                                isExpanded
                                  ? "bg-purple-600 text-white"
                                  : "bg-purple-100 text-purple-700 hover:bg-purple-200"
                              }`}
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>{wt.items.length}</span>
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>

                {/* Eye-icon Expanded Task List (Delayed / Pending highlighted in Red) */}
                {selectedWorkTypeForEye && (() => {
                  const activeGroup = workTypeBreakdown.find(
                    (w) => w.workType === selectedWorkTypeForEye
                  )
                  const taskItems = activeGroup ? activeGroup.items : []
                  return (
                    <div className="mt-4 rounded-xl border border-slate-300 overflow-hidden">
                      <div className="flex items-center justify-between bg-slate-100 px-3 py-2 border-b border-slate-300">
                        <span className="text-xs sm:text-sm font-bold text-slate-800">
                          {selectedEmployee.name} — {selectedWorkTypeForEye} Tasks ({taskItems.length})
                        </span>
                        <div className="flex items-center gap-3 text-[11px] font-semibold">
                          <span className="inline-flex items-center gap-1 text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" /> On Time
                          </span>
                          <span className="inline-flex items-center gap-1 text-rose-700">
                            <AlertTriangle className="h-3.5 w-3.5" /> Delay / Pending
                          </span>
                        </div>
                      </div>
                      {taskItems.length === 0 ? (
                        <div className="p-6 text-center text-xs text-slate-500">
                          No {selectedWorkTypeForEye} tasks found in this period.
                        </div>
                      ) : (
                        <div className="max-h-72 overflow-y-auto overflow-x-auto">
                          <table className="min-w-full border-collapse text-xs">
                            <thead className="sticky top-0 bg-slate-50 z-10">
                              <tr className="text-left font-bold text-slate-600 border-b border-slate-200">
                                <th className="px-3 py-2">Task ID</th>
                                <th className="px-3 py-2">Description</th>
                                <th className="px-3 py-2">Start Date &amp; Time</th>
                                <th className="px-3 py-2">Actual Date &amp; Time</th>
                                <th className="px-3 py-2">Status</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200">
                              {taskItems.map((t, idx) => {
                                const highlightRed = t.isDelayed || t.isPending
                                return (
                                  <tr
                                    key={`${t.id}-${idx}`}
                                    className={
                                      highlightRed
                                        ? "bg-rose-50/90 text-rose-950 border-l-4 border-l-rose-500"
                                        : "bg-white text-slate-800"
                                    }
                                  >
                                    <td className="px-3 py-2 font-bold whitespace-nowrap">
                                      #{t.id}
                                    </td>
                                    <td className="px-3 py-2 min-w-[220px]">
                                      {t.description}
                                    </td>
                                    <td className="px-3 py-2 whitespace-nowrap">
                                      {t.startDateStr || "—"}
                                    </td>
                                    <td className="px-3 py-2 whitespace-nowrap">
                                      {t.actualStr || "—"}
                                    </td>
                                    <td className="px-3 py-2 whitespace-nowrap">
                                      {t.isDelayed ? (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-600 text-white">
                                          <AlertTriangle className="h-3 w-3" /> Delay
                                        </span>
                                      ) : t.isPending ? (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700 border border-rose-300">
                                          <Clock className="h-3 w-3" /> Pending
                                        </span>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700">
                                          <CheckCircle2 className="h-3 w-3" /> On Time
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )
                })()}
              </div>
            </div>
          </div>
        )}
      </div>
    </AdminLayout>
  )
}
