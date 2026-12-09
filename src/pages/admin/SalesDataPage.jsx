"use client"
import { useState, useEffect, useCallback, useMemo, memo, useRef } from "react"
import { CheckCircle2, Upload, X, Search, History, ArrowLeft, Filter, Edit, Camera, Image as ImageIcon, Clipboard, RefreshCw, Download } from "lucide-react"
import AdminLayout from "../../components/layout/AdminLayout"
import { supabase } from "../../lib/supabaseClient"
import { uploadImageToCloudinary } from "../../lib/cloudinary"
import { jsPDF } from "jspdf"
import autoTable from "jspdf-autotable"

// Configuration object - Move all configurations here
const CONFIG = {
  // Google Apps Script URL
  APPS_SCRIPT_URL:
    "https://script.google.com/macros/s/AKfycbyAy98t3XAyRP3pFE7XOoDiTDU3Yc9WOIFayRXELW2XnUAzl7yE9bnO94GvZV0wJkH_/exec",
  // Google Drive folder ID for file uploads
  DRIVE_FOLDER_ID: "1txwq9Rhrz5G7348qPtpNX0IGPdGlw6J7",
  // Sheet name to work with
  SHEET_NAME: "Checklist",
  // Page configuration
  PAGE_CONFIG: {
    title: "Checklist Tasks",
    historyTitle: "Checklist Task History",
    description: "Showing both completed and pending tasks for today, tomorrow, and past due dates",
    historyDescription: "Read-only view of completed tasks with submission history (excluding admin-processed items)",
  },
}

// Move this function before any component logic, right after CONFIG
const parseDateFromDDMMYYYY = (dateStr) => {
  if (!dateStr || typeof dateStr !== "string") return null
  const datePart = dateStr.includes(" ") ? dateStr.split(" ")[0] : dateStr
  const parts = datePart.split("/")
  if (parts.length !== 3) return null
  return new Date(parts[2], parts[1] - 1, parts[0])
}

// Tasks saved without a time default to 18:00 (6:00 PM) — the same convention
// used for the stored data, so display and sorting agree.
const DEFAULT_TIME_LABEL = "6:00 PM"
const DEFAULT_TIME_MINUTES = 18 * 60

// Format a raw "HH:MM[:SS]" time part into "h:mm AM/PM".
const formatTimeLabel = (timeStr) => {
  const parts = String(timeStr || "").trim().split(":")
  if (parts.length < 2) return DEFAULT_TIME_LABEL
  const hours = parseInt(parts[0], 10)
  const minutes = parseInt(parts[1], 10)
  if (isNaN(hours) || isNaN(minutes)) return DEFAULT_TIME_LABEL
  const ampm = hours >= 12 ? "PM" : "AM"
  const displayHours = hours % 12 === 0 ? 12 : hours % 12
  return `${displayHours}:${String(minutes).padStart(2, "0")} ${ampm}`
}

// Every table shows BOTH the date and a time for each row, so the column never
// renders a blank time.
const splitDateTime = (value) => {
  const raw = String(value || "").trim()
  if (!raw) return { date: "", time: "" }
  const spaceIdx = raw.indexOf(" ")
  if (spaceIdx === -1) return { date: raw, time: DEFAULT_TIME_LABEL }
  return { date: raw.slice(0, spaceIdx), time: formatTimeLabel(raw.slice(spaceIdx + 1)) }
}

// Minutes since midnight — orders same-day rows 9:00 AM before 10:00 AM.
const getMinutesOfDay = (value) => {
  const raw = String(value || "").trim()
  const spaceIdx = raw.indexOf(" ")
  if (spaceIdx === -1) return DEFAULT_TIME_MINUTES
  const parts = raw.slice(spaceIdx + 1).trim().split(":")
  if (parts.length < 2) return DEFAULT_TIME_MINUTES
  const hours = parseInt(parts[0], 10)
  const minutes = parseInt(parts[1], 10)
  if (isNaN(hours) || isNaN(minutes)) return DEFAULT_TIME_MINUTES
  return hours * 60 + minutes
}

// True when both values fall on the same calendar day (time ignored).
const isSameCalendarDay = (a, b) => {
  const dateA = parseDateFromDDMMYYYY(a)
  const dateB = parseDateFromDDMMYYYY(b)
  if (!dateA || !dateB) return false
  return dateA.getTime() === dateB.getTime()
}

const isEmpty = (value) => {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "")
}

const getTaskStatus = (
  actualValue,
  adminDoneValue,
  taskStartDate,
  assignedTo
) => {
  // Column K (col10) = Actual value
  if (
    !isEmpty(adminDoneValue) &&
    adminDoneValue.toString().trim() === "Admin Done"
  ) {
    return "Admin Done";
  }

  // Check for "Leave" status from Column Q (passed as argument or need to refactor function signature)
  // Since I can't easily change all call sites of getTaskStatus right now, I will handle "Leave" display directly in the render logic or wrapper.
  // BUT, `filteredHistoryData` uses `getSubmissionStatus` and checks statuses.
  // It might be better to just let "Leave" be a distinct status if I can pass it.

  if (actualValue && actualValue.toString().trim() !== "") {
    return "Done";
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const taskDate = parseDateFromDDMMYYYY(taskStartDate);

  if (taskDate) {
    taskDate.setHours(0, 0, 0, 0);

    // Check if task is strictly in the past
    if (taskDate.getTime() < today.getTime()) {
      return "Overdue";
    }
  }

  return "Pending";
};

// Helper to check if status is "Leave"
const isLeaveStatus = (leaveValue) => {
  return !isEmpty(leaveValue) && leaveValue.toString().trim().toLowerCase().startsWith("leave");
};

const getStatusColor = (status) => {
  if (status === "Leave") return "bg-red-100 text-red-800"; // Red styling for Leave
  switch (status) {
    case "Done":
      return "bg-green-100 text-green-800";
    case "Admin Done":
      return "bg-blue-100 text-blue-800";
    case "Overdue":
      return "bg-red-600 text-white"; // Changed to blood red background with white text
    case "Pending":
      return "bg-orange-100 text-black";
    default:
      return "bg-gray-100 text-gray-800";
  }
};


const getWorkTypeColor = (workType) => {
  switch (String(workType || "").toLowerCase()) {
    case "meeting":
      return "bg-violet-100 text-violet-700 border border-violet-200";
    case "report":
      return "bg-cyan-100 text-cyan-700 border border-cyan-200";
    default:
      return "bg-slate-100 text-slate-700 border border-slate-200";
  }
};


// Parse "DD/MM/YYYY[ HH:MM[:SS]]" into a comparable minute-precision timestamp.
const parseDateTimeToMs = (value) => {
  const dateObj = parseDateFromDDMMYYYY(value)
  if (!dateObj) return null
  const mins = getMinutesOfDay(value)
  return new Date(
    dateObj.getFullYear(),
    dateObj.getMonth(),
    dateObj.getDate(),
    Math.floor(mins / 60),
    mins % 60,
    0,
    0
  ).getTime()
}

// Format Actual Date & Time strictly as DD/MM/YYYY and HH:mm (24-hour).
const formatActualDateTimeParts = (value) => {
  const raw = String(value || "").trim()
  if (!raw) return { date: "", time: "" }
  const spaceIdx = raw.indexOf(" ")
  if (spaceIdx === -1) return { date: raw, time: "" }
  const datePart = raw.slice(0, spaceIdx)
  const timeParts = raw.slice(spaceIdx + 1).trim().split(":")
  const hh = timeParts[0] ? timeParts[0].padStart(2, "0") : "00"
  const mm = timeParts[1] ? timeParts[1].padStart(2, "0") : "00"
  return { date: datePart, time: `${hh}:${mm}` }
}

const getSubmissionStatus = (actualDate, delayColumn, leaveColumn, taskStartDate) => {
  if (isLeaveStatus(leaveColumn)) {
    return { status: 'Leave', color: 'red' }
  }

  const actualNotNull = !isEmpty(actualDate)
  const delayNotNull = !isEmpty(delayColumn)

  if (actualNotNull) {
    const actualMs = parseDateTimeToMs(actualDate)
    const scheduledMs = parseDateTimeToMs(taskStartDate)
    if (actualMs !== null && scheduledMs !== null && actualMs > scheduledMs) {
      return { status: 'Delay', color: 'red' }
    }
    if (delayNotNull) {
      return { status: 'Delay', color: 'red' }
    }
    return { status: 'On time', color: 'green' }
  } else {
    return { status: '—', color: 'gray' }
  }
}

const MemoizedTaskRow = memo(({
  account,
  isSelected,
  additionalData,
  remarksData,
  onCheckboxClick,
  onAdditionalDataChange,
  onRemarksChange,
  onImageUpload
}) => {
  const isLeave = isLeaveStatus(account["col16"]);
  const taskStatus = isLeave ? "Leave" : getTaskStatus(account["col10"], account["col15"], account["col6"], account["col4"]);
  const isDisabled = taskStatus === "Admin Done" || taskStatus === "Done" || taskStatus === "Leave";
  const isNotToday = taskStatus === "Overdue";

  return (
    <tr
      className={`group ${isSelected ? "bg-purple-50" : ""} ${isNotToday ? "bg-white border-l-4 border-red-600" : "hover:bg-gray-50"} ${isDisabled ? "opacity-90 cursor-not-allowed" : ""}`}
    >
      <td className={`px-3 py-4 w-12 sticky left-0 z-30 ${isSelected ? "bg-purple-50" : isNotToday ? "bg-white" : "bg-white group-hover:bg-gray-50"}`}>
        <input
          type="checkbox"
          className="h-4 w-4 rounded border-gray-300 text-purple-600 focus:ring-purple-500"
          checked={isSelected}
          onChange={(e) => onCheckboxClick(e, account._id)}
          disabled={isDisabled}
        />
      </td>
      <td className={`px-3 py-4 w-20 sticky left-12 z-30 ${isSelected ? "bg-purple-50" : isNotToday ? "bg-white" : "bg-white group-hover:bg-gray-50"}`}>
        <div className={`text-sm break-words font-medium ${isNotToday ? "text-red-600" : "text-gray-900"}`}>
          {account["col1"] || "—"}
        </div>
      </td>
      <td className="px-3 py-4 min-w-[80px]">
        <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${getStatusColor(taskStatus)}`}>
          {taskStatus}
        </span>
      </td>
      {/* Keep all other existing td elements with the same text color logic */}

      <td className="px-3 py-4 min-w-[100px]">
        <div className={`text-sm break-words font-medium ${isNotToday ? "text-red-600" : "text-gray-900"}`}>
          {account["col4"] || "—"}
        </div>
      </td>
      <td className={`px-3 py-4 ${isNotToday ? "bg-white border-l-4 border-white" : "hover:bg-gray-50"} min-w-[100px]`}>
        <select
          disabled={!isSelected}
          value={additionalData || ""}
          onChange={(e) => onAdditionalDataChange(account._id, e.target.value)}
          className={`border border-gray-300 rounded-md px-2 py-1 w-full ${isNotToday ? "text-red-600" : "text-black"} disabled:bg-gray-100 disabled:cursor-not-allowed text-sm font-medium ${isDisabled ? "opacity-50" : ""}`}
        >
          <option value="">Select...</option>
          <option value="Yes">Yes</option>
          <option value="No">No</option>
        </select>
      </td>
      <td className={`px-3 py-4 ${isNotToday ? "bg-white border-l-4 border-white" : "hover:bg-gray-50"} min-w-[150px]`}>
        <input
          type="text"
          placeholder="Enter remarks"
          disabled={!isSelected || !additionalData}
          value={remarksData || ""}
          onChange={(e) => onRemarksChange(account._id, e.target.value)}
          className={`border rounded-md px-2 py-1 w-full border-gray-300 ${isNotToday ? "placeholder" : ""} disabled:bg-gray-100 disabled:cursor-not-allowed text-sm break-words font-medium ${isDisabled ? "opacity-50" : ""}`}
        />
      </td>
      <td className="px-3 py-4 min-w-[200px]">
        <div className={`text-sm break-words font-medium ${isNotToday ? "text-red-600" : "text-gray-900"} ${isDisabled ? "opacity-50" : ""}`} title={account["col5"]}>
          {account["col5"] || "—"}
        </div>
      </td>
      <td className={`px-3 py-4 ${isNotToday ? "bg-white border-l-4 border-white" : "hover:bg-gray-50"} min-w-[150px]`}>
        <div className={`text-sm break-words ${isNotToday ? "text-red-600" : "text-gray-900"} ${isDisabled ? "opacity-50" : ""}`}>
          {account["col6"] ? (
            <div>
              <div className="font-medium break-words">
                {splitDateTime(account["col6"]).date}
              </div>
              <div className={`text-xs font-semibold break-words ${isNotToday ? "text-red-500" : "text-blue-600"}`}>
                {splitDateTime(account["col6"]).time}
              </div>
            </div>
          ) : (
            "—"
          )}
        </div>
      </td>
      <td className={`px-3 py-4 min-w-[110px] ${isDisabled ? "opacity-50" : ""}`}>
        <div className={`text-sm break-words font-medium ${isNotToday ? "text-red-600" : "text-gray-900"}`}>
          {account["col7"] || "—"}
        </div>
        <span className={`mt-1 inline-flex px-2 py-0.5 text-[11px] font-semibold rounded-full ${getWorkTypeColor(account["col17"])}`}>
          {account["col17"] || "Task"}
        </span>
      </td>


      <td className="px-3 py-4 bg-green-50 min-w-[120px]">
        {account.image ? (
          <div className={`flex flex-col gap-2 ${isDisabled ? "opacity-50" : ""}`}>
            {Array.isArray(account.image) ? (
              account.image.map((file, idx) => (
                <div key={idx} className="flex items-center">
                  <img
                    src={URL.createObjectURL(file)}
                    alt="Receipt"
                    className="h-8 w-8 object-cover rounded-md mr-2 flex-shrink-0"
                  />
                  <div className="flex flex-col min-w-0">
                    <span className="text-xs text-gray-500 truncate max-w-[80px]" title={file.name}>
                      {file.name}
                    </span>
                    <span className="text-xs text-green-600 font-medium">Ready</span>
                  </div>
                </div>
              ))
            ) : (
              <div className="flex items-center">
                <img
                  src={account.image}
                  alt="Receipt"
                  className="h-10 w-10 object-cover rounded-md mr-2 flex-shrink-0"
                />
                <div className="flex flex-col min-w-0">
                  <button
                    className="text-xs text-purple-600 hover:text-purple-800 break-words font-medium text-left"
                    onClick={() => window.open(account.image, "_blank")}
                  >
                    View Full Image
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {account["col9"]?.toUpperCase() === "YES" && (
              <span className="text-xs text-red-600 font-medium break-words">
                Required Upload *
              </span>
            )}
            <div className="flex gap-3">
              {/* Camera Icon */}
              <label
                className={`flex flex-col items-center justify-center cursor-pointer p-2 rounded-md border border-gray-200 bg-gray-50 hover:bg-purple-50 transition-colors ${account["col9"]?.toUpperCase() === "YES" ? "text-red-600 border-red-200" : "text-purple-600"} ${isDisabled || !isSelected ? "opacity-50 pointer-events-none" : ""}`}
                title="Take Photo"
              >
                <Camera className="h-5 w-5 mb-1" />
                <span className="text-[10px] font-medium">Camera</span>
                <input
                  type="file"
                  className="hidden"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => onImageUpload(account._id, e)}
                  disabled={!isSelected}
                />
              </label>

              {/* Gallery Icon */}
              <label
                className={`flex flex-col items-center justify-center cursor-pointer p-2 rounded-md border border-gray-200 bg-gray-50 hover:bg-purple-50 transition-colors ${account["col9"]?.toUpperCase() === "YES" ? "text-red-600 border-red-200" : "text-purple-600"} ${isDisabled || !isSelected ? "opacity-50 pointer-events-none" : ""}`}
                title="Choose from Gallery"
              >
                <ImageIcon className="h-5 w-5 mb-1" />
                <span className="text-[10px] font-medium">Gallery</span>
                <input
                  type="file"
                  className="hidden"
                  accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
                  multiple
                  onChange={(e) => onImageUpload(account._id, e)}
                  disabled={!isSelected}
                />
              </label>

              {/* Paste Icon: paste a copied screenshot/image directly from the clipboard */}
              <button
                type="button"
                title="Paste screenshot from clipboard"
                disabled={!isSelected}
                onClick={async () => {
                  try {
                    if (!navigator.clipboard || !navigator.clipboard.read) {
                      alert("Clipboard paste is not supported in this browser. Please use Camera or Gallery.");
                      return;
                    }
                    const clipboardItems = await navigator.clipboard.read();
                    const files = [];
                    for (const clipItem of clipboardItems) {
                      const imageType = clipItem.types.find((t) => t.startsWith("image/"));
                      if (imageType) {
                        const blob = await clipItem.getType(imageType);
                        const ext = imageType.split("/")[1] || "png";
                        files.push(new File([blob], `screenshot_${Date.now()}.${ext}`, { type: imageType }));
                      }
                    }
                    if (files.length === 0) {
                      alert("No image found in clipboard. Take a screenshot first, then tap Paste.");
                      return;
                    }
                    onImageUpload(account._id, { target: { files } });
                  } catch (err) {
                    console.error("Paste failed:", err);
                    alert("Could not paste image. Please allow clipboard access, or use Camera/Gallery.");
                  }
                }}
                className={`flex flex-col items-center justify-center cursor-pointer p-2 rounded-md border border-gray-200 bg-gray-50 hover:bg-purple-50 transition-colors ${account["col9"]?.toUpperCase() === "YES" ? "text-red-600 border-red-200" : "text-purple-600"} ${isDisabled || !isSelected ? "opacity-50 pointer-events-none" : ""}`}
              >
                <Clipboard className="h-5 w-5 mb-1" />
                <span className="text-[10px] font-medium">Paste</span>
              </button>
            </div>
          </div>
        )}
      </td>
    </tr>
  );
});

function AccountDataPage() {
  const [accountData, setAccountData] = useState([])
  const [selectedItems, setSelectedItems] = useState(new Set())
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [successMessage, setSuccessMessage] = useState("")
  const [additionalData, setAdditionalData] = useState({})
  const [searchTerm, setSearchTerm] = useState("")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [remarksData, setRemarksData] = useState({})
  // Tracks whether a successful load has ever completed, so a failed
  // background poll (see the 15s auto-refresh effect below) knows whether
  // it's safe to keep showing already-loaded data instead of surfacing an error.
  const hasLoadedOnceRef = useRef(false)
  const [historyData, setHistoryData] = useState([])
  const [showHistory, setShowHistory] = useState(false)
  const [membersList, setMembersList] = useState([])
  const [selectedMembers, setSelectedMembers] = useState([])
  const [startDate, setStartDate] = useState("")
  const [endDate, setEndDate] = useState("")
  const [userRole, setUserRole] = useState("")
  const [username, setUsername] = useState("")
  const [selectedStatus, setSelectedStatus] = useState("") // New filter for status
  const [workTypeFilter, setWorkTypeFilter] = useState("") // Filter for Task / Meeting / Report
  const [attachmentFilter, setAttachmentFilter] = useState("") // New filter for attachment
  const [showFilters, setShowFilters] = useState(false) // Toggle for filter section
  const [nameSearchTerm, setNameSearchTerm] = useState("") // Search term for name dropdown
  const [editingRemarks, setEditingRemarks] = useState({});
  const [tempRemarks, setTempRemarks] = useState({});
  const ITEMS_PER_PAGE = 100
  const [currentPage, setCurrentPage] = useState(1)
  const [historyPage, setHistoryPage] = useState(1)


  // Admin history selection states
  const [selectedHistoryItems, setSelectedHistoryItems] = useState([])
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const memberDropdownRef = useRef(null);

  // Admin Leave Modal states
  const [showLeaveModal, setShowLeaveModal] = useState(false);
  const [leavePerson, setLeavePerson] = useState("");
  const [leaveFromDate, setLeaveFromDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [leaveToDate, setLeaveToDate] = useState(() => new Date().toISOString().split("T")[0]);
  const [leaveReason, setLeaveReason] = useState("");
  const [markingLeave, setMarkingLeave] = useState(false);
  const [leaveModalMsg, setLeaveModalMsg] = useState(null);

  const handleApplyLeave = async () => {
    if (!leavePerson) {
      setLeaveModalMsg({ type: "error", text: "Please select an employee." });
      return;
    }
    if (!leaveFromDate || !leaveToDate) {
      setLeaveModalMsg({ type: "error", text: "Please select From Date and To Date." });
      return;
    }
    const fromD = new Date(`${leaveFromDate}T00:00:00`);
    const toD = new Date(`${leaveToDate}T23:59:59`);
    if (fromD > toD) {
      setLeaveModalMsg({ type: "error", text: "From Date cannot be after To Date." });
      return;
    }

    setMarkingLeave(true);
    setLeaveModalMsg(null);
    try {
      const { data: rows, error: fetchErr } = await supabase
        .from("Checklist")
        .select('"Task ID", "Task Start Date", "Actual", "Leave"')
        .ilike("Name", leavePerson.trim());

      if (fetchErr) throw fetchErr;

      const matchingIds = (rows || [])
        .filter((r) => {
          if (!isEmpty(r["Actual"])) return false;
          const rawDate = r["Task Start Date"];
          if (!rawDate) return false;
          const parsed = parseDateFromDDMMYYYY(String(rawDate));
          if (!parsed) return false;
          return parsed >= fromD && parsed <= toD;
        })
        .map((r) => r["Task ID"])
        .filter((id) => id !== null && id !== undefined);

      if (matchingIds.length === 0) {
        setLeaveModalMsg({
          type: "error",
          text: `No pending tasks found for ${leavePerson} between ${leaveFromDate} and ${leaveToDate}.`,
        });
        setMarkingLeave(false);
        return;
      }

      const leaveVal = leaveReason.trim() ? `Leave - ${leaveReason.trim()}` : "Leave";
      const { error: updateErr } = await supabase
        .from("Checklist")
        .update({ Leave: leaveVal })
        .in("Task ID", matchingIds);

      if (updateErr) throw updateErr;

      setLeaveModalMsg({
        type: "success",
        text: `Leave marked for ${leavePerson} on ${matchingIds.length} task(s).`,
      });
      await fetchSheetData();
      setTimeout(() => {
        setShowLeaveModal(false);
        setLeaveModalMsg(null);
        setLeaveReason("");
      }, 1200);
    } catch (err) {
      console.error("Error marking leave:", err);
      setLeaveModalMsg({
        type: "error",
        text: err?.message || "Failed to mark leave. Make sure the Leave column exists in Checklist table.",
      });
    } finally {
      setMarkingLeave(false);
    }
  };
  const [markingAsDone, setMarkingAsDone] = useState(false)
  const [confirmationModal, setConfirmationModal] = useState({
    isOpen: false,
    itemCount: 0,
  })
  const [showExportModal, setShowExportModal] = useState(false)
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState("")
  // Function to determine submission status
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (
        isDropdownOpen &&
        memberDropdownRef.current &&
        !memberDropdownRef.current.contains(event.target)
      ) {
        setIsDropdownOpen(false);
      }
    };

    if (isDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('touchstart', handleClickOutside);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
        document.removeEventListener('touchstart', handleClickOutside);
      };
    }
  }, [isDropdownOpen]);


  const handleEditRemarks = async (id, currentRemarks, historyItem) => {
    try {
      const newRemarks = tempRemarks[id] || currentRemarks || "";
      const taskId = historyItem.col1 ? parseInt(historyItem.col1, 10) : historyItem._taskId;

      const { error } = await supabase
        .from('Checklist')
        .update({ Remarks: newRemarks })
        .eq('Task ID', taskId);

      if (error) throw error;

      // Update local state
      setHistoryData(prev =>
        prev.map(item =>
          item._id === id ? { ...item, col13: newRemarks } : item
        )
      );
      setEditingRemarks(prev => ({ ...prev, [id]: false }));
      setSuccessMessage("Remarks updated successfully!");

      // Clear temporary remarks
      setTempRemarks(prev => {
        const newTemp = { ...prev };
        delete newTemp[id];
        return newTemp;
      });
    } catch (error) {
      console.error("Error updating remarks:", error);
      setSuccessMessage(`Failed to update remarks: ${error.message}`);
    }
  };

  const formatDateTimeToDDMMYYYY = useCallback((date) => {
    const day = date.getDate().toString().padStart(2, "0")
    const month = (date.getMonth() + 1).toString().padStart(2, "0")
    const year = date.getFullYear()
    const hours = date.getHours().toString().padStart(2, "0")
    const minutes = date.getMinutes().toString().padStart(2, "0")
    const seconds = date.getSeconds().toString().padStart(2, "0")
    return `${day}/${month}/${year} ${hours}:${minutes}:${seconds}`
  }, [])

  const formatDateToDDMMYYYY = useCallback((date) => {
    const day = date.getDate().toString().padStart(2, "0")
    const month = (date.getMonth() + 1).toString().padStart(2, "0")
    const year = date.getFullYear()
    return `${day}/${month}/${year}`
  }, [])



  useEffect(() => {
    const role = sessionStorage.getItem("role")
    const user = sessionStorage.getItem("username")
    setUserRole(role || "")
    setUsername(user || "")
  }, [])

  // Add this useEffect for cleanup
  useEffect(() => {
    return () => {
      // Cleanup object URLs on component unmount
      accountData.forEach(account => {
        if (account.image && typeof account.image !== 'string' && account.image instanceof File) {
          URL.revokeObjectURL(account.image)
        }
      })
    }
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchTerm(searchTerm)
    }, 300)

    return () => clearTimeout(timer)
  }, [searchTerm])

  // Parse Google Sheets date-time to handle DD/MM/YYYY HH:MM:SS format
  const parseGoogleSheetsDateTime = (dateTimeStr) => {
    if (!dateTimeStr) return ""
    // Handle DD/MM/YYYY or D/M/YYYY (with optional comma and 12h am/pm or 24h time)
    if (typeof dateTimeStr === "string") {
      const dmyMatch = dateTimeStr
        .trim()
        .match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i)
      if (dmyMatch) {
        const day = dmyMatch[1].padStart(2, "0")
        const month = dmyMatch[2].padStart(2, "0")
        const year = dmyMatch[3]
        if (dmyMatch[4] !== undefined && dmyMatch[5] !== undefined) {
          let hours = Number.parseInt(dmyMatch[4], 10)
          const minutes = dmyMatch[5].padStart(2, "0")
          const seconds = (dmyMatch[6] || "00").padStart(2, "0")
          const meridiem = dmyMatch[7] ? dmyMatch[7].toLowerCase() : null
          if (meridiem === "pm" && hours < 12) hours += 12
          if (meridiem === "am" && hours === 12) hours = 0
          return `${day}/${month}/${year} ${String(hours).padStart(2, "0")}:${minutes}:${seconds}`
        }
        return `${day}/${month}/${year}`
      }
    }
    // Handle Google Sheets Date(year,month,day) format
    if (typeof dateTimeStr === "string" && dateTimeStr.startsWith("Date(")) {
      const match = /Date\((\d+),(\d+),(\d+)\)/.exec(dateTimeStr)
      if (match) {
        const year = Number.parseInt(match[1], 10)
        const month = Number.parseInt(match[2], 10)
        const day = Number.parseInt(match[3], 10)
        return `${day.toString().padStart(2, "0")}/${(month + 1).toString().padStart(2, "0")}/${year}`
      }
    }
    // Try to parse as a regular date
    try {
      const date = new Date(dateTimeStr)
      if (!isNaN(date.getTime())) {
        // Check if the original string contained time information
        if (typeof dateTimeStr === "string" && (dateTimeStr.includes(":") || dateTimeStr.includes("T"))) {
          return formatDateTimeToDDMMYYYY(date)
        } else {
          return formatDateToDDMMYYYY(date)
        }
      }
    } catch (error) {
      console.error("Error parsing date-time:", error)
    }
    return dateTimeStr
  }

  // Parse date from DD/MM/YYYY or DD/MM/YYYY HH:MM:SS format for comparison
  const parseDateFromDDMMYYYY = useCallback((dateStr) => {
    if (!dateStr || typeof dateStr !== "string") return null
    const trimmed = dateStr.trim()
    const [datePart, timePart] = trimmed.includes(" ") ? trimmed.split(" ") : [trimmed, ""]
    const parts = datePart.split("/")
    if (parts.length !== 3) return null
    const date = new Date(parts[2], parts[1] - 1, parts[0])
    if (timePart) {
      const tParts = timePart.split(":")
      if (tParts.length >= 2) {
        date.setHours(
          parseInt(tParts[0], 10) || 0,
          parseInt(tParts[1], 10) || 0,
          parseInt(tParts[2], 10) || 0,
          0
        )
      }
    }
    return date
  }, [])

  const sortDateWise = (a, b) => {
    const dateStrA = a["col6"] || ""
    const dateStrB = b["col6"] || ""
    const dateA = parseDateFromDDMMYYYY(dateStrA)
    const dateB = parseDateFromDDMMYYYY(dateStrB)
    if (!dateA) return 1
    if (!dateB) return -1
    return dateA.getTime() - dateB.getTime()
  }

  const resetFilters = useCallback(() => {
    setSearchTerm("")
    setSelectedMembers([])
    setStartDate("")
    setEndDate("")
    setSelectedStatus("")
    setNameSearchTerm("")
    setAttachmentFilter("")
    setWorkTypeFilter("")
  }, [])

  const exportToExcel = () => {
    const dataToExport = showHistory ? filteredHistoryData : filteredAccountData
    if (!dataToExport || dataToExport.length === 0) {
      alert("No data to export")
      return
    }

    const headers = [
      "Task ID",
      "Department",
      "Given By",
      "Name",
      "Task Description",
      "Work Type",
      "Task Start Date",
      "Frequency",
      "Actual Time",
      "Delay",
      "Status",
      "Remarks",
      "Admin Done"
    ]

    const rows = dataToExport.map(row => [
      row.col1 ?? row["Task ID"] ?? "",
      row.col2 ?? row["Department"] ?? "",
      row.col3 ?? row["Given By"] ?? "",
      row.col4 ?? row["Name"] ?? "",
      row.col5 ?? row["Task Description"] ?? "",
      row.col17 || row["Work Type"] || "Task",
      row.col6 ?? row["Task Start Date"] ?? "",
      row.col7 ?? row["Freq / Work Type"] ?? "",
      row.col10 ?? row["Actual Time"] ?? "",
      row.col11 ?? row["Delay"] ?? "",
      row.col12 ?? row["Status"] ?? "",
      row.col13 ?? row["Remarks"] ?? "",
      row.col15 ?? row["Admin"] ?? ""
    ])

    const csvContent = [headers, ...rows]
      .map(r => r.map(cell => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\r\n")

    const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `checklist-${showHistory ? "history" : "tasks"}-${new Date().toISOString().split('T')[0]}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    setShowExportModal(false)
  }

  const exportToPdf = () => {
    const dataToExport = showHistory ? filteredHistoryData : filteredAccountData
    if (!dataToExport || dataToExport.length === 0) {
      alert("No data to export")
      return
    }

    const doc = new jsPDF({ orientation: 'landscape' })
    const margin = 10
    const columns = ["Task ID", "Department", "Given By", "Name", "Description", "Work Type", "Start Date", "Freq", "Actual", "Status", "Remarks"]
    const rows = dataToExport.map(row => [
      String(row.col1 ?? row["Task ID"] ?? ""),
      String(row.col2 ?? row["Department"] ?? ""),
      String(row.col3 ?? row["Given By"] ?? ""),
      String(row.col4 ?? row["Name"] ?? ""),
      String(row.col5 ?? row["Task Description"] ?? "").substring(0, 50),
      String(row.col17 || row["Work Type"] || "Task"),
      String(row.col6 ?? row["Task Start Date"] ?? ""),
      String(row.col7 ?? row["Freq / Work Type"] ?? ""),
      String(row.col10 ?? row["Actual Time"] ?? ""),
      String(row.col12 ?? row["Status"] ?? ""),
      String(row.col13 ?? row["Remarks"] ?? "").substring(0, 30)
    ])

    autoTable(doc, {
      head: [columns],
      body: rows,
      startY: 20,
      margin: { top: margin, right: margin, bottom: margin, left: margin },
      styles: { fontSize: 7.5, cellPadding: 2 },
      headStyles: { fillColor: [147, 51, 234], textColor: 255, fontStyle: 'bold' }
    })

    doc.save(`checklist-${showHistory ? "history" : "tasks"}-${new Date().toISOString().split('T')[0]}.pdf`)
    setShowExportModal(false)
  }

  // Admin functions for history management
  const handleMarkMultipleDone = async () => {
    if (selectedHistoryItems.length === 0) {
      return
    }
    if (markingAsDone) return

    // Open confirmation modal
    setConfirmationModal({
      isOpen: true,
      itemCount: selectedHistoryItems.length,
    })
  }

  // Confirmation modal component
  const ConfirmationModal = ({ isOpen, itemCount, onConfirm, onCancel }) => {
    if (!isOpen) return null

    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
        <div className="bg-white rounded-lg shadow-xl p-6 max-w-md w-full mx-4">
          <div className="flex items-center justify-center mb-4">
            <div className="bg-yellow-100 text-yellow-600 rounded-full p-3 mr-4">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-6 w-6"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
            </div>
            <h2 className="text-xl font-bold text-gray-800">Mark Items as Admin Done</h2>
          </div>

          <p className="text-gray-600 text-center mb-6">
            Are you sure you want to mark {itemCount} {itemCount === 1 ? "item" : "items"} as Admin Done?
          </p>

          <div className="flex justify-center space-x-4">
            <button
              onClick={onCancel}
              className="px-4 py-2 bg-gray-200 text-gray-700 rounded-md hover:bg-gray-300 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={onConfirm}
              className="px-4 py-2 bg-green-600 text-white rounded-md hover:bg-green-700 transition-colors"
            >
              Confirm
            </button>
          </div>
        </div>
      </div>
    )
  }

  // Admin Done submission handler - Store "Done" text instead of timestamp
  const confirmMarkDone = async () => {
    // Close the modal
    setConfirmationModal({ isOpen: false, itemCount: 0 });
    setMarkingAsDone(true);
    try {
      for (const historyItem of selectedHistoryItems) {
        const taskId = historyItem.col1 ? parseInt(historyItem.col1, 10) : historyItem._taskId;
        await supabase
          .from('Checklist')
          .update({ 'Admin Done': 'Admin Done' })
          .eq('Task ID', taskId);
      }

      setHistoryData((prev) =>
        prev.filter((item) => !selectedHistoryItems.some((selected) => selected._id === item._id))
      );

      setSelectedHistoryItems([]);
      setSuccessMessage(`Successfully marked ${selectedHistoryItems.length} items as Admin Done!`);

      fetchSheetData();
    } catch (error) {
      console.error("Error marking tasks as Admin Done:", error);
      setSuccessMessage(`Failed to mark tasks as Admin Done: ${error.message}`);
    } finally {
      setMarkingAsDone(false);
    }
  };

  const filteredAccountData = useMemo(() => {
    if (!accountData.length) return []

    let filtered = accountData.filter((account) => !isLeaveStatus(account["col16"]));

    if (debouncedSearchTerm) {
      const lowerSearchTerm = searchTerm.toLowerCase();
      filtered = filtered.filter((account) =>
        Object.values(account).some(
          (value) => value && value.toString().toLowerCase().includes(lowerSearchTerm),
        ),
      );
    }

    if (selectedStatus) {
      filtered = filtered.filter((account) => {
        if (selectedStatus === "Admin Done") {
          return !isEmpty(account["col15"]) && account["col15"].toString().trim() === "Admin Done";
        } else {
          const taskStatus = getTaskStatus(account["col10"], account["col15"], account["col6"], account["col4"]);
          return taskStatus === selectedStatus;
        }
      });
    }

    if (workTypeFilter) {
      filtered = filtered.filter(
        (account) => (account["col17"] || "Task") === workTypeFilter
      );
    }

    if (selectedMembers.length > 0) {
      filtered = filtered.filter((account) => selectedMembers.includes(account["col4"]));
    }

    if (startDate || endDate) {
      const effectiveEnd = endDate || startDate;
      filtered = filtered.filter((account) => {
        const itemDate = parseDateFromDDMMYYYY(account["col6"]);
        if (!itemDate) return false;

        if (startDate) {
          const startDateParts = startDate.split("-");
          const startDateObj = new Date(startDateParts[0], startDateParts[1] - 1, startDateParts[2]);
          startDateObj.setHours(0, 0, 0, 0);
          if (itemDate < startDateObj) return false;
        }

        if (effectiveEnd) {
          const endDateParts = effectiveEnd.split("-");
          const endDateObj = new Date(endDateParts[0], endDateParts[1] - 1, endDateParts[2]);
          endDateObj.setHours(23, 59, 59, 999);
          if (itemDate > endDateObj) return false;
        }

        return true;
      });
    }

    // Sort with grace period consideration
    return filtered.sort((a, b) => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const yesterday = new Date(today);
      yesterday.setDate(today.getDate() - 1);

      const dateA = parseDateFromDDMMYYYY(a["col6"]);
      const dateB = parseDateFromDDMMYYYY(b["col6"]);

      // List of users who get 1-day grace period
      const usersWithGracePeriod = [
        "ARCHANA DAY",
        "AMITA, POONIYA",
        "INDRAJEET"
      ].map(name => name.toUpperCase());

      const isAGracePeriodUser = a["col4"] && usersWithGracePeriod.includes(a["col4"].trim().toUpperCase());
      const isBGracePeriodUser = b["col4"] && usersWithGracePeriod.includes(b["col4"].trim().toUpperCase());

      const isATodayTask = dateA && dateA.setHours(0, 0, 0, 0) === today.getTime();
      const isAYesterdayTask = isAGracePeriodUser && dateA && dateA.setHours(0, 0, 0, 0) === yesterday.getTime();
      const isATodayOrYesterdayTask = isATodayTask || isAYesterdayTask;

      const isBTodayTask = dateB && dateB.setHours(0, 0, 0, 0) === today.getTime();
      const isBYesterdayTask = isBGracePeriodUser && dateB && dateB.setHours(0, 0, 0, 0) === yesterday.getTime();
      const isBTodayOrYesterdayTask = isBTodayTask || isBYesterdayTask;

      // Today's (and yesterday's for grace period users) tasks always come first
      if (isATodayOrYesterdayTask && !isBTodayOrYesterdayTask) return -1;
      if (!isATodayOrYesterdayTask && isBTodayOrYesterdayTask) return 1;

      // For today's/yesterday's tasks: Pending first, then sort by oldest
      if (isATodayOrYesterdayTask && isBTodayOrYesterdayTask) {
        const statusA = getTaskStatus(a["col10"], a["col15"], a["col6"], a["col4"]);
        const statusB = getTaskStatus(b["col10"], b["col15"], b["col6"], b["col4"]);

        if (statusA === "Pending" && statusB !== "Pending") return -1;
        if (statusA !== "Pending" && statusB === "Pending") return 1;

        // Both same status, sort by oldest first
        const dateStrA = a["col6"] || "";
        const dateStrB = b["col6"] || "";
        const parsedDateA = parseDateFromDDMMYYYY(dateStrA);
        const parsedDateB = parseDateFromDDMMYYYY(dateStrB);

        if (!parsedDateA && !parsedDateB) return 0;
        if (!parsedDateA) return 1;
        if (!parsedDateB) return -1;

        const timeDiff = parsedDateA.getTime() - parsedDateB.getTime();
        return timeDiff !== 0 ? timeDiff : (Number(a["col1"]) || 0) - (Number(b["col1"]) || 0);
      }

      // For non-today tasks: sort by status and date
      const statusA = getTaskStatus(a["col10"], a["col15"], a["col6"], a["col4"]);
      const statusB = getTaskStatus(b["col10"], b["col15"], b["col6"], b["col4"]);

      if (statusA === "Pending" && statusB !== "Pending") return -1;
      if (statusA !== "Pending" && statusB === "Pending") return 1;

      if (statusA === "Pending" && statusB === "Pending") {
        const dateStrA = a["col6"] || "";
        const dateStrB = b["col6"] || "";
        const parsedDateA = parseDateFromDDMMYYYY(dateStrA);
        const parsedDateB = parseDateFromDDMMYYYY(dateStrB);

        if (!parsedDateA && !parsedDateB) return 0;
        if (!parsedDateA) return 1;
        if (!parsedDateB) return -1;

        const timeDiff = parsedDateA.getTime() - parsedDateB.getTime();
        return timeDiff !== 0 ? timeDiff : (Number(a["col1"]) || 0) - (Number(b["col1"]) || 0);
      }

      const dateStrA = a["col6"] || "";
      const dateStrB = b["col6"] || "";
      const parsedDateA = parseDateFromDDMMYYYY(dateStrA);
      const parsedDateB = parseDateFromDDMMYYYY(dateStrB);

      if (!parsedDateA && !parsedDateB) return 0;
      if (!parsedDateA) return 1;
      if (!parsedDateB) return -1;

      // Within a single day always run earliest-time-first (9:00 AM before
      // 10:00 AM); across different days keep the newest day on top.
      if (isSameCalendarDay(dateStrA, dateStrB)) {
        const minuteDiff = getMinutesOfDay(dateStrA) - getMinutesOfDay(dateStrB);
        return minuteDiff !== 0 ? minuteDiff : (Number(a["col1"]) || 0) - (Number(b["col1"]) || 0);
      }

      return parsedDateB.getTime() - parsedDateA.getTime();
    });
  }, [accountData, debouncedSearchTerm, searchTerm, selectedStatus, selectedMembers, startDate, endDate, workTypeFilter]);

  // Replace existing filteredHistoryData with this
  const filteredHistoryData = useMemo(() => {
    if (!historyData.length) return []

    return historyData
      .filter((item) => {
        const matchesSearch = searchTerm
          ? Object.values(item).some(
            (value) => value && value.toString().toLowerCase().includes(searchTerm.toLowerCase()),
          )
          : true
        const matchesMember = selectedMembers.length > 0 ? selectedMembers.includes(item["col4"]) : true

        let matchesStatus = true;
        if (selectedStatus && !showHistory) {
          if (selectedStatus === "Leave") {
            matchesStatus = isLeaveStatus(item["col16"]);
          } else {
            const submissionStatus = getSubmissionStatus(item["col10"], item["col11"], item["col16"], item["col6"]);
            if (selectedStatus === "Done") {
              matchesStatus = submissionStatus.status === "On time" || submissionStatus.status === "Late Submitted";
            } else if (selectedStatus === "Pending") {
              matchesStatus = submissionStatus.status === "—";
            } else if (selectedStatus === "On time") {
              matchesStatus = submissionStatus.status === "On time";
            } else if (selectedStatus === "Late Submitted") {
              matchesStatus = submissionStatus.status === "Late Submitted";
            }
          }
        }

        let matchesDateRange = true
        if (startDate || endDate) {
          const effectiveEnd = endDate || startDate
          const itemDate = parseDateFromDDMMYYYY(item["col6"])
          if (!itemDate) {
            matchesDateRange = false
          } else {
            itemDate.setHours(0, 0, 0, 0)
            if (startDate) {
              const startDateParts = startDate.split("-")
              const startDateObj = new Date(startDateParts[0], startDateParts[1] - 1, startDateParts[2])
              startDateObj.setHours(0, 0, 0, 0)
              if (itemDate.getTime() < startDateObj.getTime()) matchesDateRange = false
            }
            if (effectiveEnd) {
              const endDateParts = effectiveEnd.split("-")
              const endDateObj = new Date(endDateParts[0], endDateParts[1] - 1, endDateParts[2])
              endDateObj.setHours(0, 0, 0, 0)
              if (itemDate.getTime() > endDateObj.getTime()) matchesDateRange = false
            }
          }
        }

        let matchesAttachment = true;
        if (attachmentFilter === "NoPic") {
          matchesAttachment = !item["col14"] || item["col14"].trim() === "";
        } else if (attachmentFilter === "HasPic") {
          matchesAttachment = !!item["col14"] && item["col14"].trim() !== "";
        }

        const matchesWorkType = workTypeFilter
          ? (item["col17"] || "Task") === workTypeFilter
          : true

        return matchesSearch && matchesMember && matchesStatus && matchesDateRange && matchesAttachment && matchesWorkType
      })
      .sort((a, b) => {
        const dateStrA = a["col10"] || ""
        const dateStrB = b["col10"] || ""
        const dateA = parseDateFromDDMMYYYY(dateStrA)
        const dateB = parseDateFromDDMMYYYY(dateStrB)
        if (!dateA) return 1
        if (!dateB) return -1
        // Same day reads earliest-time-first (9:00 AM before 10:00 AM);
        // newer days still stay on top.
        if (isSameCalendarDay(dateStrA, dateStrB)) {
          return getMinutesOfDay(dateStrA) - getMinutesOfDay(dateStrB)
        }
        return dateB.getTime() - dateA.getTime()
      })
  }, [historyData, searchTerm, selectedMembers, selectedStatus, startDate, endDate, parseDateFromDDMMYYYY, attachmentFilter, workTypeFilter])

  const totalHistoryPages = Math.max(1, Math.ceil(filteredHistoryData.length / ITEMS_PER_PAGE))
  const safeHistoryPage = Math.min(historyPage, totalHistoryPages)
  const displayedHistoryData = useMemo(() => {
    const start = (safeHistoryPage - 1) * ITEMS_PER_PAGE
    return filteredHistoryData.slice(start, start + ITEMS_PER_PAGE)
  }, [filteredHistoryData, safeHistoryPage]);

  const getTaskStatistics = useCallback(() => {
    const totalCompleted = historyData.length
    const memberStats =
      selectedMembers.length > 0
        ? selectedMembers.reduce((stats, member) => {
          const memberTasks = historyData.filter((task) => task["col4"] === member).length
          return {
            ...stats,
            [member]: memberTasks,
          }
        }, {})
        : {}
    const filteredTotal = filteredHistoryData.length
    return {
      totalCompleted,
      memberStats,
      filteredTotal,
    }
  }, [historyData, selectedMembers, filteredHistoryData])

  const handleMemberSelection = useCallback((member) => {
    setSelectedMembers((prev) => {
      if (prev.includes(member)) {
        return prev.filter((item) => item !== member)
      } else {
        return [...prev, member]
      }
    })
  }, [])

  const getFilteredMembersList = useCallback(() => {
    if (userRole === "admin") {
      return membersList
    } else {
      return membersList.filter((member) => member.toLowerCase() === username.toLowerCase())
    }
  }, [membersList, userRole, username])

  const isFetchingRef = useRef(false)

  // isBackground=true is used by the poll below: it refetches silently
  // (no spinner) and, on failure, keeps whatever data is already on screen
  // instead of blanking it out over a transient network hiccup.
  const fetchSheetData = useCallback(async (isBackground = false) => {
    if (isFetchingRef.current) return
    isFetchingRef.current = true
    try {
      if (!isBackground) setLoading(true)
      const currentUsername = sessionStorage.getItem("username")
      const currentUserRole = sessionStorage.getItem("role")
      const userParam = (currentUserRole !== "admin" && currentUsername) ? `&user=${encodeURIComponent(currentUsername)}` : ""
      const pendingAccounts = []
      const historyRows = []
      
      let supabaseRows = []
      let from = 0
      const pageSize = 1000
      while (true) {
        let query = supabase.from('Checklist').select('*')
        if (currentUserRole !== "admin" && currentUsername) {
          query = query.ilike('Name', currentUsername.trim())
        }
        const { data: pageData, error: sbError } = await query
          .order('Task ID', { ascending: false })
          .range(from, from + pageSize - 1)
        if (sbError) throw sbError
        if (!pageData || pageData.length === 0) break
        supabaseRows = supabaseRows.concat(pageData)
        if (pageData.length < pageSize) break
        from += pageSize
      }

      const today = new Date()
      const tomorrow = new Date(today)
      tomorrow.setDate(today.getDate() + 1)
      const todayStr = formatDateToDDMMYYYY(today)
      const tomorrowStr = formatDateToDDMMYYYY(tomorrow)

      // For users with grace period: also include yesterday's tasks
      const yesterday = new Date(today)
      yesterday.setDate(today.getDate() - 1)
      const yesterdayStr = formatDateToDDMMYYYY(yesterday)

      const membersSet = new Set()
      let rows = [
        { c: [] }, // dummy header row for 1-based index
        ...(supabaseRows || []).map((r) => ({
          c: [
            { v: r['Timestamp'] || '' },
            { v: r['Task ID'] || '' },
            { v: r['Department'] || r['Firm'] || '' },
            { v: r['Given By'] || '' },
            { v: r['Name'] || '' },
            { v: r['Tast Descriptions'] || r['Task Description'] || '' },
            { v: r['Task Start Date'] || '' },
            { v: r['Freq'] || '' },
            { v: r['Enable Reminders'] || '' },
            { v: r['Require Attachment'] || '' },
            { v: r['Actual'] || '' },
            { v: r['Delay'] || '' },
            { v: r['Status'] || '' },
            { v: r['Remarks'] || '' },
            { v: r['Uploaded Image'] || '' },
            { v: r['Admin Done'] || '' },
            { v: r['Leave'] || '' },
            { v: r['Work Type'] || '' },
          ]
        }))
      ]

      // List of users who get 1-day grace period
      const usersWithGracePeriod = [
        "ARCHANA DAY",
        "AMITA, POONIYA",
        "INDRAJEET"
      ].map(name => name.toUpperCase());

      rows.forEach((row, rowIndex) => {
        if (rowIndex === 0) return
        let rowValues = []
        if (row.c) {
          rowValues = row.c.map((cell) => (cell && cell.v !== undefined ? cell.v : ""))
        } else if (Array.isArray(row)) {
          rowValues = row
        } else {
          return
        }

        const assignedTo = rowValues[4] || "Unassigned"
        membersSet.add(assignedTo)
        const isUserMatch = currentUserRole === "admin" || assignedTo.toLowerCase() === currentUsername.toLowerCase()
        if (!isUserMatch && currentUserRole !== "admin") return

        const columnGValue = rowValues[6] // Task Start Date
        const columnKValue = rowValues[10] // Actual Date
        const columnMValue = rowValues[12] // Status (DONE)
        const columnPValue = rowValues[15] // Admin Processed Date (Column P)
        const columnQValue = rowValues[16] // Leave Status (Column Q)

        const rowDateStr = columnGValue ? String(columnGValue).trim() : ""
        const formattedRowDate = parseGoogleSheetsDateTime(rowDateStr)
        const googleSheetsRowIndex = rowIndex + 1

        const taskId = rowValues[1] || ""
        const stableId = taskId
          ? `task_${taskId}_${googleSheetsRowIndex}`
          : `row_${googleSheetsRowIndex}_${Math.random().toString(36).substring(2, 15)}`

        const rowData = {
          _id: stableId,
          _rowIndex: googleSheetsRowIndex,
          _taskId: taskId,
        }

        const columnHeaders = [
          { id: "col0", label: "Timestamp", type: "string" },
          { id: "col1", label: "Task ID", type: "string" },
          { id: "col2", label: "Firm", type: "string" },
          { id: "col3", label: "Given By", type: "string" },
          { id: "col4", label: "Name", type: "string" },
          { id: "col5", label: "Task Description", type: "string" },
          { id: "col6", label: "Task Start Date", type: "datetime" },
          { id: "col7", label: "Freq", type: "string" },
          { id: "col8", label: "Enable Reminders", type: "string" },
          { id: "col9", label: "Require Attachment", type: "string" },
          { id: "col10", label: "Actual", type: "datetime" },
          { id: "col11", label: "Delay", type: "string" },
          { id: "col12", label: "Status", type: "string" },
          { id: "col13", label: "Remarks", type: "string" },
          { id: "col14", label: "Uploaded Image", type: "string" },
          { id: "col15", label: "Admin Done", type: "string" },
          { id: "col16", label: "Leave", type: "string" },
          { id: "col17", label: "Work Type", type: "string" },
        ]

        columnHeaders.forEach((header, index) => {
          const cellValue = rowValues[index]
          if (
            header.type === "datetime" ||
            header.type === "date" ||
            (cellValue && String(cellValue).startsWith("Date("))
          ) {
            rowData[header.id] = cellValue ? parseGoogleSheetsDateTime(String(cellValue)) : ""
          } else if (header.type === "number" && cellValue !== null && cellValue !== "") {
            rowData[header.id] = cellValue
          } else {
            rowData[header.id] = cellValue !== null ? cellValue : ""
          }
        })

        const hasColumnG = !isEmpty(columnGValue)
        const hasColumnK = !isEmpty(columnKValue)
        const isAdminDone = !isEmpty(columnPValue) && columnPValue.toString().trim() === "Admin Done"
        const isLeave = isLeaveStatus(columnQValue);

        // HISTORY LOGIC: For history, collect tasks that are Completed OR Admin Done OR Leave
        // User request: "when Column Q (index-16) have Leave value ... show that data in history page"
        if (hasColumnG) {
          const isUserHistoryMatch = currentUserRole === "admin" || assignedTo.toLowerCase() === currentUsername.toLowerCase()
          // Matches if: (Has Actual Date AND NOT Leave) OR Admin Done OR Leave
          // Basically, any "finished" state.
          // Note: Originally history required `hasColumnK`.
          const isCompleted = hasColumnK || isAdminDone || isLeave;

          if (isUserHistoryMatch && isCompleted) {
            historyRows.push(rowData)
          }
        }

        // TASK PAGE LOGIC: Show Pending and Overdue tasks
        // Exclude: Done, Admin Done, Leave
        if (hasColumnG) {
          const rowDate = parseDateFromDDMMYYYY(formattedRowDate)
          const isToday = formattedRowDate.startsWith(todayStr)
          const isTomorrow = formattedRowDate.startsWith(tomorrowStr)
          const isYesterday = formattedRowDate.startsWith(yesterdayStr)
          const isPastDate = rowDate && rowDate <= today

          // Only add to tasks if it's NOT done, NOT admin done, AND NOT Leave
          const isNotDone = !hasColumnK && !isAdminDone && !isLeave

          const assignedToUpper = assignedTo.trim().toUpperCase();
          const isUserWithGracePeriod = usersWithGracePeriod.includes(assignedToUpper);

          // For users with grace period: include today, tomorrow, yesterday, and past dates
          if (isUserWithGracePeriod) {
            if ((isToday || isTomorrow || isYesterday || isPastDate) && isNotDone) {
              pendingAccounts.push(rowData)
            }
          } else {
            // For all other users: normal logic (today, tomorrow, past dates)
            if ((isToday || isTomorrow || isPastDate) && isNotDone) {
              pendingAccounts.push(rowData)
            }
          }
        }
      })

      const sortedMembers = Array.from(membersSet).sort()
      setMembersList(sortedMembers)
      // Preserve any image a user has locally attached but not submitted yet —
      // a background refresh (15s poll) would otherwise overwrite accountData
      // with fresh server data that has no idea about that local attachment,
      // making the just-picked image silently disappear before submit.
      setAccountData((prev) => {
        const localImages = new Map()
        prev.forEach((item) => {
          if (item.image) localImages.set(item._id, item.image)
        })
        return localImages.size > 0
          ? pendingAccounts.map((item) =>
              localImages.has(item._id) ? { ...item, image: localImages.get(item._id) } : item
            )
          : pendingAccounts
      })
      setHistoryData(historyRows)
      hasLoadedOnceRef.current = true
      // Removed localStorage caching to guarantee 100% real-time data & avoid cross-user leakage
      if (!isBackground) setLoading(false)

      // Background multi-stage parallel loader to fetch complete history across ALL dates
      const fetchFullHistoricalData = async () => {
        try {
          let countQuery = supabase.from('Checklist').select('*', { count: 'exact', head: true });
          if (currentUserRole !== "admin" && currentUsername) {
            countQuery = countQuery.ilike('Name', currentUsername.trim());
          }
          const { count, error: cErr } = await countQuery;
          if (cErr || !count || count <= 2500) return;

          const total = count;
          const PAGE_SIZE = 1000;
          const totalPages = Math.ceil(total / PAGE_SIZE);
          const CONCURRENT_BATCH = 10;
          const allHistory = [...historyRows];
          const seenIds = new Set(historyRows.map(h => String(h._taskId || h._id)));

          for (let i = 2; i < totalPages; i += CONCURRENT_BATCH) {
            const pagePromises = [];
            for (let j = i; j < Math.min(i + CONCURRENT_BATCH, totalPages); j++) {
              const from = j * PAGE_SIZE;
              const to = Math.min((j + 1) * PAGE_SIZE - 1, total - 1);
              let pQuery = supabase
                .from('Checklist')
                .select('*')
                .order('Task ID', { ascending: false })
                .range(from, to);
              if (currentUserRole !== "admin" && currentUsername) {
                pQuery = pQuery.ilike('Name', currentUsername.trim());
              }
              pagePromises.push(pQuery);
            }
            const results = await Promise.all(pagePromises);
            for (const res of results) {
              if (res.data) {
                res.data.forEach((r) => {
                  const assignedTo = r['Name'] || "Unassigned";
                  const isUserHistoryMatch = currentUserRole === "admin" || assignedTo.toLowerCase() === currentUsername.toLowerCase();
                  if (!isUserHistoryMatch) return;

                  const columnGValue = r['Task Start Date'];
                  const columnKValue = r['Actual'];
                  const columnPValue = r['Admin Done'];
                  const columnQValue = r['Leave'];

                  const hasColumnG = !isEmpty(columnGValue);
                  const hasColumnK = !isEmpty(columnKValue);
                  const isAdminDone = !isEmpty(columnPValue) && columnPValue.toString().trim() === "Admin Done";
                  const isLeave = isLeaveStatus(columnQValue);

                  const isCompleted = hasColumnK || isAdminDone || isLeave;
                  const taskId = r['Task ID'] || "";
                  const key = String(taskId || `idx_${allHistory.length}`);

                  if (hasColumnG && isCompleted && !seenIds.has(key)) {
                    seenIds.add(key);
                    const rowData = {
                      _id: taskId ? `task_${taskId}_${allHistory.length}` : `row_${allHistory.length}_${Math.random().toString(36).substring(2, 9)}`,
                      _rowIndex: allHistory.length + 1,
                      _taskId: taskId,
                      col0: r['Timestamp'] || '',
                      col1: r['Task ID'] || '',
                      col2: r['Department'] || r['Firm'] || '',
                      col3: r['Given By'] || '',
                      col4: r['Name'] || '',
                      col5: r['Tast Descriptions'] || r['Task Description'] || '',
                      col6: parseGoogleSheetsDateTime(String(r['Task Start Date'] || '')),
                      col7: r['Freq'] || '',
                      col8: r['Enable Reminders'] || '',
                      col9: r['Require Attachment'] || '',
                      col10: r['Actual'] ? parseGoogleSheetsDateTime(String(r['Actual'])) : '',
                      col11: r['Delay'] || '',
                      col12: r['Status'] || '',
                      col13: r['Remarks'] || '',
                      col14: r['Uploaded Image'] || '',
                      col15: r['Admin Done'] || '',
                      col16: r['Leave'] || '',
                      col17: r['Work Type'] || '',
                    };
                    allHistory.push(rowData);
                  }
                });
              }
            }
          }
          if (allHistory.length > historyRows.length) {
            setHistoryData(allHistory);
          }
        } catch (hErr) {
          console.warn('Background full history fetch:', hErr);
        }
      };

      fetchFullHistoricalData();
    } catch (error) {
      console.error("Error fetching sheet data:", error)
      if (!isBackground || !hasLoadedOnceRef.current) {
        setError("Failed to load account data: " + error.message)
      }
      if (!isBackground) setLoading(false)
    } finally {
      isFetchingRef.current = false
    }
  }, [])

  useEffect(() => {
    // 100% Real-time direct fetch on page load
    fetchSheetData(false)
  }, [fetchSheetData])

  // Near-real-time refresh driven by Supabase realtime instead of a 45s poll:
  // the page only re-fetches when Checklist actually changes. A long fallback
  // covers a dropped socket, and nothing is fetched while the tab is hidden —
  // a hidden tab just refreshes once when it becomes visible again.
  useEffect(() => {
    let debounceTimer
    let staleWhileHidden = false

    const refresh = () => {
      if (document.hidden) {
        staleWhileHidden = true
        return
      }
      fetchSheetData(true)
    }

    const debouncedRefresh = () => {
      clearTimeout(debounceTimer)
      debounceTimer = setTimeout(refresh, 3000)
    }

    const channel = supabase
      .channel('checklist-page-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'Checklist' }, debouncedRefresh)
      .subscribe()

    const fallbackInterval = setInterval(refresh, 5 * 60 * 1000)

    const onVisibilityChange = () => {
      if (!document.hidden && staleWhileHidden) {
        staleWhileHidden = false
        fetchSheetData(true)
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      clearTimeout(debounceTimer)
      clearInterval(fallbackInterval)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      supabase.removeChannel(channel)
    }
  }, [fetchSheetData])

  // Checkbox handlers with better state management
  const handleSelectItem = useCallback((id, isChecked) => {
    console.log(`Checkbox action: ${id} -> ${isChecked}`)
    setSelectedItems((prev) => {
      const newSelected = new Set(prev)
      if (isChecked) {
        newSelected.add(id)
      } else {
        newSelected.delete(id)
        // Clean up related data when unchecking
        setAdditionalData((prevData) => {
          const newAdditionalData = { ...prevData }
          delete newAdditionalData[id]
          return newAdditionalData
        })
        setRemarksData((prevRemarks) => {
          const newRemarksData = { ...prevRemarks }
          delete newRemarksData[id]
          return newRemarksData
        })
      }
      console.log(`Updated selection: ${Array.from(newSelected)}`)
      return newSelected
    })
  }, [])

  const handleCheckboxClick = useCallback(
    (e, id) => {
      e.stopPropagation()
      const isChecked = e.target.checked
      console.log(`Checkbox clicked: ${id}, checked: ${isChecked}`)
      handleSelectItem(id, isChecked)
    },
    [handleSelectItem],
  )

  const handleSelectAllItems = useCallback(
    (e) => {
      e.stopPropagation();
      const checked = e.target.checked;

      if (checked) {
        // Only select items that are not disabled (today's tasks only)
        const enabledIds = filteredAccountData
          .filter((item) => {
            const taskStatus = getTaskStatus(item["col10"], item["col15"], item["col6"]);
            return taskStatus !== "Admin Done" && taskStatus !== "Done" && taskStatus !== "Disabled";
          })
          .map((item) => item._id);

        setSelectedItems(new Set(enabledIds));
        console.log(`Selected all enabled items: ${enabledIds}`);
      } else {
        setSelectedItems(new Set());
        setAdditionalData({});
        setRemarksData({});
        console.log("Cleared all selections");
      }
    },
    [filteredAccountData],
  );

  // Add these optimized handlers inside the component
  const handleAdditionalDataChange = useCallback((id, value) => {
    setAdditionalData((prev) => ({ ...prev, [id]: value }))
    if (value !== "No") {
      setRemarksData((prev) => {
        const newData = { ...prev }
        delete newData[id]
        return newData
      })
    }
  }, [])

  const handleRemarksChange = useCallback((id, value) => {
    setRemarksData((prev) => ({ ...prev, [id]: value }))
  }, [])

  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearchTerm, selectedStatus, selectedMembers, startDate, endDate, workTypeFilter]);

  useEffect(() => {
    setHistoryPage(1);
  }, [debouncedSearchTerm, selectedStatus, selectedMembers, startDate, endDate, showHistory, workTypeFilter, attachmentFilter]);

  const totalAccountPages = Math.max(1, Math.ceil(filteredAccountData.length / ITEMS_PER_PAGE));
  const safeCurrentPage = Math.min(currentPage, totalAccountPages);
  const displayedAccountData = useMemo(() => {
    const start = (safeCurrentPage - 1) * ITEMS_PER_PAGE;
    return filteredAccountData.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredAccountData, safeCurrentPage]);

  const handleImageUpload = useCallback(async (id, e) => {
    const files = Array.from(e.target.files);
    if (!files.length) return;

    setAccountData((prev) => {
      const updated = prev.map((item) => {
        if (item._id === id) {
          // If we want to revoke object URLs, we'd need to track them, 
          // but creating them in render is fine for small amounts.
          return { ...item, image: files }
        }
        return item
      })
      return updated
    })
  }, [])

  const fileToBase64 = (file) => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.readAsDataURL(file)
      reader.onload = () => resolve(reader.result)
      reader.onerror = (error) => reject(error)
    })
  }

  const toggleHistory = useCallback(() => {
    setShowHistory((prev) => !prev)
    resetFilters()
  }, [resetFilters])

  // MAIN SUBMIT FUNCTION
  const handleSubmit = async () => {
    const selectedItemsArray = Array.from(selectedItems);
    if (selectedItemsArray.length === 0) {
      alert("Please select at least one item to submit");
      return;
    }

    const missingRemarks = selectedItemsArray.filter((id) => {
      const additionalStatus = additionalData[id];
      const remarks = remarksData[id];
      return additionalStatus === "No" && (!remarks || remarks.trim() === "");
    });

    if (missingRemarks.length > 0) {
      alert(`Please provide remarks for items marked as "No". ${missingRemarks.length} item(s) are missing remarks.`);
      return;
    }

    const missingRequiredImages = selectedItemsArray.filter((id) => {
      const item = accountData.find((account) => account._id === id);
      const requiresAttachment = item["col9"] && item["col9"].toUpperCase() === "YES";
      return requiresAttachment && (!item.image || (Array.isArray(item.image) && item.image.length === 0));
    });

    if (missingRequiredImages.length > 0) {
      alert(
        `Please upload images for all required attachments. ${missingRequiredImages.length} item(s) are missing required images.`
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const now = new Date();
      const currentTimestamp = formatDateTimeToDDMMYYYY(now);
      const todayFormatted = formatDateTimeToDDMMYYYY(now);

      const imageUrlMap = {};

      for (const id of selectedItemsArray) {
        const item = accountData.find((account) => account._id === id);
        if (!item) continue;

        if (Array.isArray(item.image) && item.image.length > 0) {
          const urls = [];
          for (const file of item.image) {
            if (file instanceof File) {
              try {
                const url = await uploadImageToCloudinary(file);
                if (url) urls.push(url);
              } catch (uploadErr) {
                console.error("Cloudinary upload error:", uploadErr);
              }
            }
          }
          imageUrlMap[id] = urls.join(", ");
        } else if (item.image instanceof File) {
          try {
            const url = await uploadImageToCloudinary(item.image);
            if (url) imageUrlMap[id] = url;
          } catch (uploadErr) {
            console.error("Cloudinary upload error:", uploadErr);
          }
        }
      }

      // Update in Supabase Checklist table
      for (const id of selectedItemsArray) {
        const item = accountData.find((account) => account._id === id);
        if (!item) continue;

        const taskId = item['col1'] ? parseInt(item['col1'], 10) : item._taskId;

        const updatePayload = {
          Actual: currentTimestamp,
          Status: additionalData[id] || "Yes",
          Remarks: remarksData[id] || "",
        };

        if (imageUrlMap[id]) {
          updatePayload['Uploaded Image'] = imageUrlMap[id];
        }

        const { error: updateErr } = await supabase
          .from('Checklist')
          .update(updatePayload)
          .eq('Task ID', taskId);

        if (updateErr) {
          console.error("Failed to update task in Supabase:", taskId, updateErr);
        }
      }

      // Optimistic UI updates
      const submittedItemsForHistory = selectedItemsArray.map((id) => {
        const item = accountData.find((account) => account._id === id);
        return {
          ...item,
          col10: todayFormatted,
          col12: additionalData[id] || "Yes",
          col13: remarksData[id] || "",
          col14: imageUrlMap[id] || (item.image && typeof item.image === "string" ? item.image : ""),
        };
      });

      // Update local state
      setAccountData((prev) => prev.filter((item) => !selectedItems.has(item._id)));
      setHistoryData((prev) => [...submittedItemsForHistory, ...prev]);
      setSelectedItems(new Set());
      setAdditionalData({});
      setRemarksData({});
      setSuccessMessage(`Successfully submitted ${selectedItemsArray.length} task(s)!`);

      // Refresh data
      await fetchSheetData();
    } catch (error) {
      console.error("Submission error:", error);
      alert("Error occurred during submission: " + (error.message || error));
    } finally {
      setIsSubmitting(false);
    }
  };

  // Convert Set to Array for display
  const selectedItemsCount = selectedItems.size

  // Filter Section inline rendering
  const renderFilterSection = () => {
    const filteredMembersList = getFilteredMembersList().filter(member =>
      member.toLowerCase().includes(nameSearchTerm.toLowerCase())
    );

    return (
      <div className="p-3 sm:p-4 border-b border-purple-100 bg-gray-50">
        <div className="grid grid-cols-1 sm:flex sm:flex-wrap sm:items-center sm:justify-center gap-3 sm:gap-4">
          {/* Status Filter (Only on Active Tasks page) */}
          {!showHistory && (
            <div className="flex flex-col">
              <label className="text-xs sm:text-sm font-medium text-purple-700 mb-1">
                Filter by Status:
              </label>
              <select
                value={selectedStatus}
                onChange={(e) => setSelectedStatus(e.target.value)}
                className="bg-white border-2 border-purple-300 rounded-xl px-3 sm:px-4 py-2 text-sm w-full sm:w-auto sm:min-w-[140px] focus:outline-none focus:ring-2 focus:ring-purple-400 shadow-[0_4px_10px_rgba(168,85,247,0.2)] transition-all cursor-pointer"
              >
                <option value="">All Status</option>
                <option value="Pending">Pending (Today Only)</option>
                <option value="Disabled">Overdue</option>
              </select>
            </div>
          )}

          {/* Work Type Filter */}
          <div className="flex flex-col">
            <label className="text-xs sm:text-sm font-medium text-purple-700 mb-1">
              Filter by Work Type:
            </label>
            <div className="flex flex-wrap items-center gap-2">
              {[
                { value: "", label: "All" },
                { value: "Task", label: "Task" },
                { value: "Meeting", label: "Meeting" },
                { value: "Report", label: "Report" },
              ].map((opt) => (
                <label
                  key={opt.label}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer border transition-colors ${
                    workTypeFilter === opt.value
                      ? "bg-purple-600 text-white border-purple-600 shadow-sm"
                      : "bg-white text-gray-700 border-purple-200 hover:bg-purple-50"
                  }`}
                >
                  <input
                    type="radio"
                    name="salesModalWorkTypeFilter"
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
          </div>

          {/* Name/Member Filter with Search Dropdown */}
          {getFilteredMembersList().length > 0 && (
            <div ref={memberDropdownRef} className="flex flex-col relative">
              <label className="text-xs sm:text-sm font-medium text-purple-700 mb-1">
                Filter by Member:
              </label>
              <div className="relative">
                {/* Search input that triggers dropdown */}
                <div className="relative">
                  <Search
                    className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400"
                    size={14}
                  />
                  <input
                    type="text"
                    placeholder="Search members..."
                    value={nameSearchTerm}
                    onChange={(e) => setNameSearchTerm(e.target.value)}
                    onClick={() => setIsDropdownOpen(true)}
                    className="bg-white border-2 border-purple-300 rounded-xl pl-8 pr-4 py-2 text-sm w-full sm:w-[200px] focus:outline-none focus:ring-2 focus:ring-purple-400 shadow-[0_4px_10px_rgba(168,85,247,0.2)] transition-all cursor-text placeholder-gray-500"
                  />
                </div>

                {/* Dropdown - only shows when clicked and has items */}
                {isDropdownOpen && filteredMembersList.length > 0 && (
                  <div className="absolute top-full left-0 right-0 z-50 mt-1 max-h-40 overflow-y-auto p-2 border border-gray-200 rounded-md bg-white shadow-lg">
                    <div className="space-y-2">
                      {filteredMembersList.map((member, idx) => (
                        <div key={idx} className="flex items-center">
                          <input
                            id={`member-${idx}`}
                            type="checkbox"
                            className="h-4 w-4 rounded border-gray-300 text-purple-600 focus:ring-purple-500"
                            checked={selectedMembers.includes(member)}
                            onChange={() => handleMemberSelection(member)}
                          />
                          <label
                            htmlFor={`member-${idx}`}
                            className="ml-2 text-sm text-gray-700 whitespace-nowrap"
                          >
                            {member}
                          </label>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Selected members display */}
                {selectedMembers.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {selectedMembers.map((member) => (
                      <span
                        key={member}
                        className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-purple-100 text-purple-800"
                      >
                        {member}
                        <button
                          onClick={() => handleMemberSelection(member)}
                          className="ml-1 text-purple-600 hover:text-purple-800"
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Date Range Filter */}
          <div className="flex flex-col">
            <label className="text-xs sm:text-sm font-medium text-purple-700 mb-1">
              Filter by Date Range:
            </label>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
              <div className="flex flex-col sm:flex-row sm:items-center min-w-0">
                <label
                  htmlFor="start-date"
                  className="text-xs sm:text-sm text-gray-700 mb-0.5 sm:mb-0 sm:mr-1"
                >
                  From
                </label>
                <input
                  id="start-date"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="bg-white border-2 border-purple-300 rounded-xl px-2 sm:px-3 py-1.5 text-xs sm:text-sm w-full min-w-0 focus:outline-none focus:ring-2 focus:ring-purple-400 shadow-[0_4px_10px_rgba(168,85,247,0.2)] transition-all cursor-pointer"
                />
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center min-w-0">
                <label
                  htmlFor="end-date"
                  className="text-xs sm:text-sm text-gray-700 mb-0.5 sm:mb-0 sm:mr-1"
                >
                  To
                </label>
                <input
                  id="end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="bg-white border-2 border-purple-300 rounded-xl px-2 sm:px-3 py-1.5 text-xs sm:text-sm w-full min-w-0 focus:outline-none focus:ring-2 focus:ring-purple-400 shadow-[0_4px_10px_rgba(168,85,247,0.2)] transition-all cursor-pointer"
                />
              </div>
            </div>
          </div>

          {/* Attachment Filter */}
          {showHistory && (
            <div className="flex flex-col">
              <label className="text-sm font-medium text-purple-700 mb-1">
                Filter by Picture:
              </label>
              <select
                value={attachmentFilter}
                onChange={(e) => setAttachmentFilter(e.target.value)}
                className="bg-white border-2 border-purple-300 rounded-xl px-4 py-2 text-sm min-w-[140px] focus:outline-none focus:ring-2 focus:ring-purple-400 shadow-[0_4px_10px_rgba(168,85,247,0.2)] transition-all cursor-pointer"
              >
                <option value="">All Uploads</option>
                <option value="HasPic">Pic Uploaded</option>
                <option value="NoPic">No Pic Uploaded</option>
              </select>
            </div>
          )}

          {/* Clear Filters Button */}
          {(selectedMembers.length > 0 ||
            startDate ||
            endDate ||
            searchTerm ||
            selectedStatus ||
            workTypeFilter ||
            nameSearchTerm) && (
              <button
                onClick={() => {
                  resetFilters();
                  setIsDropdownOpen(false);
                }}
                className="px-3 py-2 bg-red-100 text-red-700 rounded-md hover:bg-red-200 text-sm self-end"
              >
                Clear All Filters
              </button>
            )}
        </div>
      </div>
    );
  };



  // Leave Handler
  const handleLeave = async () => {
    // Get today's date string
    const today = new Date();
    const todayStr = formatDateToDDMMYYYY(today);

    // Determine candidate tasks: If items are selected, use those. Otherwise use all filtered items (Bulk action).
    const candidates = selectedItems.size > 0
      ? filteredAccountData.filter(item => selectedItems.has(item._id))
      : filteredAccountData;

    // Filter tasks that match today's date
    const todaysTasks = candidates.filter(task => {
      const hasColumnG = !isEmpty(task["col6"]); // Task Start Date
      if (!hasColumnG) return false;

      const rowDateStr = String(task["col6"]).trim();
      let formattedRowDate = parseGoogleSheetsDateTime(rowDateStr); // returns DD/MM/YYYY or DD/MM/YYYY HH:MM:SS

      // Strip time if present to ensure date-only comparison
      if (formattedRowDate && formattedRowDate.includes(" ")) {
        formattedRowDate = formattedRowDate.split(" ")[0];
      }

      if (formattedRowDate !== todayStr) return false;

      // Check if Column K (Index 10) is empty
      const isActualEmpty = isEmpty(task["col10"]);
      if (!isActualEmpty) return false;

      // Ensure it's not already done or leave
      const isLeave = isLeaveStatus(task["col16"]);
      if (isLeave) return false;

      return true;
    });

    if (todaysTasks.length === 0) {
      alert("No pending tasks found for today in the current view to mark as Leave.");
      return;
    }

    const confirmLeave = window.confirm(`Are you sure you want to mark ${todaysTasks.length} visible pending task(s) for TODAY as Leave?`);
    if (!confirmLeave) return;

    setIsSubmitting(true);
    try {
      // Process updates SEQUENTIALLY to avoid Google Apps Script rate limits/lock contention
      // This solves the CORS/Network error issue when updating multiple rows
      for (const item of todaysTasks) {
        const formData = new FormData();
        formData.append("sheetName", CONFIG.SHEET_NAME);
        formData.append("action", "update");
        formData.append("rowIndex", item._rowIndex);

        const rowData = Array(17).fill("");
        // Update Column K (Index 10) with today's date and Column Q (Index 16) with "Leave"
        rowData[10] = todayStr; // Index 10 is Column K (Actual Date)
        rowData[16] = "Leave"; // Index 16 is Column Q (Leave Status)

        formData.append("rowData", JSON.stringify(rowData));

        await fetch(CONFIG.APPS_SCRIPT_URL, {
          method: "POST",
          body: formData,
        }).then(res => res.json()); // Wait for each request to complete
      }

      // Batch update local state
      setAccountData((prev) => prev.map(item => {
        if (todaysTasks.find(t => t._id === item._id)) {
          // Update Col 16 (Leave) AND Col 10 (Actual Date)
          return { ...item, col10: todayStr, col16: "Leave" }
        }
        return item;
      }));

      setSelectedItems(new Set());
      setSuccessMessage(`Successfully marked ${todaysTasks.length} task(s) as Leave!`);

    } catch (error) {
      console.error("Leave update error:", error);
      alert("Error occurred while marking as Leave. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AdminLayout>
      <div className="space-y-3 sm:space-y-6">
        <div className="flex flex-col justify-between gap-3 sm:gap-4 sm:flex-row sm:items-center">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-purple-700">
            {showHistory
              ? CONFIG.PAGE_CONFIG.historyTitle
              : CONFIG.PAGE_CONFIG.title}
          </h1>

          {/* Search Input */}
          <div className="relative w-full sm:w-auto flex-grow max-w-md mx-auto sm:mx-0 group">
            <input
              type="text"
              placeholder={showHistory ? "Search history..." : "Search tasks..."}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10 pr-4 py-2.5 border border-purple-200/60 rounded-full focus:outline-none focus:ring-2 focus:ring-purple-500/30 w-full text-sm bg-white/60 backdrop-blur-sm transition-all shadow-sm hover:shadow-md hover:bg-white"
            />
            <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-purple-400 group-hover:text-purple-600 transition-colors">
              <Search size={16} strokeWidth={2.5} />
            </div>
          </div>

          {/* Action Buttons */}
          <div className="grid grid-cols-2 sm:flex sm:flex-row sm:flex-wrap items-center justify-center gap-2 sm:gap-3 w-full sm:w-auto">
            {/* Refresh Button (Desktop only; mobile uses pull-to-refresh) */}
            <button
              onClick={() => window.location.reload()}
              className="hidden sm:flex items-center justify-center py-2 px-4 bg-white text-purple-700 border border-purple-200 rounded-lg hover:bg-purple-50 hover:border-purple-300 transition-all duration-200 shadow-sm text-sm font-medium sm:min-w-[100px] sm:w-auto group"
              title="Hard Refresh"
            >
              <RefreshCw className="h-4 w-4 mr-2 group-hover:animate-spin" />
              Refresh
            </button>

            {/* Filters Button (Desktop only) */}
            <button
              onClick={() => setShowFilters(!showFilters)}
              className="hidden sm:flex items-center justify-center py-2 px-4 bg-white text-purple-700 border border-purple-200 rounded-lg hover:bg-purple-50 hover:border-purple-300 transition-all duration-200 shadow-sm text-sm font-medium sm:min-w-[100px] sm:w-auto"
            >
              <Filter className="h-4 w-4 mr-2" />
              Filters
            </button>

            {/* Export Button (Desktop only) */}
            <button
              onClick={() => setShowExportModal(true)}
              className="hidden sm:flex items-center justify-center py-2 px-4 bg-white text-purple-700 border border-purple-200 rounded-lg hover:bg-purple-50 hover:border-purple-300 transition-all duration-200 shadow-sm text-sm font-medium sm:min-w-[100px] sm:w-auto"
            >
              <Download className="h-4 w-4 mr-2" />
              Export
            </button>

            {/* History Toggle Button */}
            <button
              onClick={toggleHistory}
              className={`${showHistory ? "col-span-2 sm:col-span-1" : ""} flex items-center justify-center py-2 px-3 sm:px-4 bg-white text-purple-700 border border-purple-200 rounded-lg hover:bg-purple-50 hover:border-purple-300 transition-all duration-200 shadow-sm text-xs sm:text-sm font-medium w-full sm:min-w-[140px] sm:w-auto`}
            >
              {showHistory ? (
                <>
                  <ArrowLeft className="h-3.5 w-3.5 sm:h-4 sm:w-4 mr-1.5 sm:mr-2" />
                  Back to Tasks
                </>
              ) : (
                <>
                  <History className="h-3.5 w-3.5 sm:h-4 sm:w-4 mr-1.5 sm:mr-2" />
                  History
                </>
              )}
            </button>

            {/* Admin Mark Done (History View) */}
            {showHistory && userRole === "admin" && selectedHistoryItems.length > 0 && (
              <button
                onClick={handleMarkMultipleDone}
                disabled={markingAsDone}
                className="col-span-2 sm:col-span-1 flex items-center justify-center py-2 px-4 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-all duration-200 shadow-md text-xs sm:text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed w-full sm:min-w-[140px] sm:w-auto"
              >
                {markingAsDone ? (
                  <span className="flex items-center">
                    <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                    Processing
                  </span>
                ) : (
                  "Mark Admin Done"
                )}
              </button>
            )}

            {/* Task Actions (Tasks View) */}
            {!showHistory && (
              <>
                {/* Admin-only Mark Leave Button */}
                {userRole === "admin" && (
                  <button
                    type="button"
                    onClick={() => {
                      setLeaveModalMsg(null);
                      setShowLeaveModal(true);
                    }}
                    disabled={isSubmitting}
                    className="flex items-center justify-center py-2 px-4 bg-amber-50 text-amber-700 border border-amber-300 rounded-lg hover:bg-amber-100 transition-all duration-200 shadow-sm text-xs sm:text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed w-full sm:w-auto"
                  >
                    Mark Leave
                  </button>
                )}

                {/* Submit Button */}
                <button
                  onClick={handleSubmit}
                  disabled={selectedItemsCount === 0 || isSubmitting}
                  className="flex items-center justify-center py-2 px-4 sm:px-6 gradient-bg text-white rounded-lg hover:shadow-lg transition-all duration-200 shadow-md text-xs sm:text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed transform active:scale-95 w-full sm:min-w-[140px] sm:w-auto"
                >
                  {isSubmitting ? (
                    <span className="flex items-center">
                      <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                      </svg>
                      ...
                    </span>
                  ) : (
                    `Submit (${selectedItemsCount})`
                  )}
                </button>
              </>
            )}
          </div>

          {/* Admin Mark Done Button - Show in both mobile and desktop when conditions are met */}
          {/* {showHistory &&
            userRole === "admin" &&
            selectedHistoryItems.length > 0 && (
              <div className="sm:hidden w-full mt-2">
                <button
                  onClick={handleMarkMultipleDone}
                  disabled={markingAsDone}
                  className="w-full gradient-bg py-3 px-4 text-white rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500 focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200"
                >
                  {markingAsDone
                    ? "Processing..."
                    : `Mark ${selectedHistoryItems.length} Items as Admin Done`}
                </button>
              </div>
            )} */}
        </div>

        {/* Quick Work Type Radio Filter */}
        <div className="flex flex-nowrap items-center gap-1 sm:gap-2 overflow-x-auto bg-white/80 backdrop-blur-sm border border-purple-100 rounded-xl px-2.5 sm:px-4 py-1.5 sm:py-2.5 shadow-sm">
          <span className="text-[11px] sm:text-xs font-semibold text-purple-700 mr-0.5 sm:mr-1 shrink-0 whitespace-nowrap">Work Type:</span>
          {[
            { value: "", label: "All" },
            { value: "Task", label: "Task" },
            { value: "Meeting", label: "Meeting" },
            { value: "Report", label: "Report" },
          ].map((opt) => (
            <label
              key={opt.label}
              className={`inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-1 sm:py-1.5 rounded-full text-[11px] sm:text-xs font-medium cursor-pointer border transition-colors shrink-0 whitespace-nowrap ${
                workTypeFilter === opt.value
                  ? "bg-purple-600 text-white border-purple-600 shadow-sm"
                  : "bg-white text-gray-700 border-purple-200 hover:bg-purple-50"
              }`}
            >
              <input
                type="radio"
                name="salesBarWorkTypeFilter"
                value={opt.value}
                checked={workTypeFilter === opt.value}
                onChange={() => setWorkTypeFilter(opt.value)}
                className="sr-only"
              />
              <span
                className={`w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full border shrink-0 ${
                  workTypeFilter === opt.value
                    ? "border-white bg-white"
                    : "border-purple-400"
                }`}
              />
              {opt.label}
            </label>
          ))}
        </div>

        {successMessage && (
          <div className="bg-green-50 border border-green-200 text-green-700 px-4 py-3 rounded-md flex items-center justify-between">
            <div className="flex items-center">
              <CheckCircle2 className="h-5 w-5 mr-2 text-green-500" />
              {successMessage}
            </div>
            <button
              onClick={() => setSuccessMessage("")}
              className="text-green-500 hover:text-green-700"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        )}

        <div className="rounded-lg border border-purple-200 shadow-md bg-white overflow-hidden">
          <div className="bg-gradient-to-r from-purple-50 to-pink-50 border-b border-purple-100 p-4">
            <h2 className="text-purple-700 font-medium">
              {showHistory
                ? `Completed ${CONFIG.SHEET_NAME} Tasks`
                : `All ${CONFIG.SHEET_NAME} Tasks`}
            </h2>
            <p className="text-purple-600 text-sm">
              {showHistory
                ? `${CONFIG.PAGE_CONFIG.historyDescription} for ${userRole === "admin" ? "all" : "your"
                } tasks`
                : CONFIG.PAGE_CONFIG.description}
            </p>
          </div>

          {/* Filter Section */}
          {showFilters && renderFilterSection()}

          {loading ? (
            <div className="text-center py-12 flex justify-center">
              <div className="luxury-loader-card">
                <div className="luxury-spinner-box">
                  <div className="luxury-aura"></div>
                  <div className="luxury-track"></div>
                  <div className="luxury-ring-outer"></div>
                  <div className="luxury-ring-inner"></div>
                  <div className="luxury-core">
                    <div className="luxury-core-wave"></div>
                  </div>
                </div>
                <p className="luxury-text-title">Loading task data...</p>
                <p className="luxury-text-subtitle">Syncing with Google Sheets</p>
              </div>
            </div>
          ) : error ? (
            <div className="bg-red-50 p-4 rounded-md text-red-800 text-center">
              {error}{" "}
              <button
                className="underline ml-2"
                onClick={() => window.location.reload()}
              >
                Try again
              </button>
            </div>
          ) : showHistory ? (
            <>
              {/* Confirmation Modal */}
              <ConfirmationModal
                isOpen={confirmationModal.isOpen}
                itemCount={confirmationModal.itemCount}
                onConfirm={confirmMarkDone}
                onCancel={() =>
                  setConfirmationModal({ isOpen: false, itemCount: 0 })
                }
              />

              {/* Task Statistics */}
              <div className="p-4 border-b border-purple-100 bg-blue-50">
                <div className="flex flex-col">
                  <h3 className="text-sm font-medium text-blue-700 mb-2">
                    Task Completion Statistics:
                  </h3>
                  <div className="flex flex-wrap gap-4">
                    <div className="px-3 py-2 bg-white rounded-md shadow-sm">
                      <span className="text-xs text-gray-500">
                        Total Completed
                      </span>
                      <div className="text-lg font-semibold text-blue-600">
                        {getTaskStatistics().totalCompleted}
                      </div>
                    </div>
                    {(selectedMembers.length > 0 ||
                      startDate ||
                      endDate ||
                      searchTerm ||
                      selectedStatus ||
                      workTypeFilter) && (
                        <div className="px-3 py-2 bg-white rounded-md shadow-sm">
                          <span className="text-xs text-gray-500">
                            Filtered Results
                          </span>
                          <div className="text-lg font-semibold text-blue-600">
                            {getTaskStatistics().filteredTotal}
                          </div>
                        </div>
                      )}
                    {selectedMembers.map((member) => (
                      <div
                        key={member}
                        className="px-3 py-2 bg-white rounded-md shadow-sm"
                      >
                        <span className="text-xs text-gray-500">{member}</span>
                        <div className="text-lg font-semibold text-indigo-600">
                          {getTaskStatistics().memberStats[member]}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              {/* History Table */}
              <div className="overflow-x-auto sticky top-0 max-h-[65vh] sm:max-h-[calc(100vh-300px)] overflow-y-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50 sticky top-0 z-10">
                    <tr>
                      {/* Add this column header after the Admin Done column (if admin) or at the end */}
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[80px]">
                        Edit
                      </th>
                      {/* Submission Status Column Header */}
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider bg-blue-50 min-w-[120px]">
                        Submission Status
                      </th>
                      {/* Admin Select Column Header */}
                      {userRole === "admin" && (
                        <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider w-12">
                          <div className="flex flex-col items-center">
                            <input
                              type="checkbox"
                              className="h-4 w-4 rounded border-gray-300 text-green-600 focus:ring-green-500"
                              checked={
                                // Only consider items that are NOT "Admin Done" for select all
                                filteredHistoryData.filter(
                                  (item) =>
                                    isEmpty(item["col15"]) ||
                                    item["col15"].toString().trim() !==
                                    "Admin Done"
                                ).length > 0 &&
                                selectedHistoryItems.length ===
                                filteredHistoryData.filter(
                                  (item) =>
                                    isEmpty(item["col15"]) ||
                                    item["col15"].toString().trim() !==
                                    "Admin Done"
                                ).length
                              }
                              onChange={(e) => {
                                // Only select items that are NOT "Admin Done"
                                const unprocessedItems =
                                  filteredHistoryData.filter(
                                    (item) =>
                                      isEmpty(item["col15"]) ||
                                      item["col15"].toString().trim() !==
                                      "Admin Done"
                                  );
                                if (e.target.checked) {
                                  setSelectedHistoryItems(unprocessedItems);
                                } else {
                                  setSelectedHistoryItems([]);
                                }
                              }}
                            />
                            <span className="text-xs text-gray-400 mt-1">
                              Admin
                            </span>
                          </div>
                        </th>
                      )}
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[100px]">
                        Task ID
                      </th>


                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[100px]">
                        Name
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[200px]">
                        Task Description
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider bg-blue-50 min-w-[80px]">
                        Status
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider bg-purple-50 min-w-[150px]">
                        Remarks
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider bg-yellow-50 min-w-[140px]">
                        Task Start Date & Time
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[110px]">
                        Freq / Work Type
                      </th>


                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider bg-green-50 min-w-[140px]">
                        Actual Date & Time
                      </th>

                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[100px]">
                        Attachment
                      </th>
                      {/* Admin Done Date Column */}
                      {userRole === "admin" && (
                        <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider bg-gray-50 min-w-[140px]">
                          Admin Done
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {displayedHistoryData.length > 0 ? (
                      <>
                        {displayedHistoryData.map((history) => {
                          const submissionStatus = getSubmissionStatus(
                            history["col10"],
                            history["col11"],
                            history["col16"],
                            history["col6"]
                          );
                          return (
                            <tr key={history._id} className="hover:bg-gray-50">
                              {/* Add this cell at the end of each row, after the Admin Done column (if admin) */}
                              <td className="px-3 py-4 min-w-[80px]">
                                {editingRemarks[history._id] ? (
                                  <div className="flex space-x-2">
                                    <button
                                      onClick={() =>
                                        handleEditRemarks(
                                          history._id,
                                          history["col13"],
                                          history
                                        )
                                      }
                                      className="text-green-600 hover:text-green-800"
                                      title="Save"
                                    >
                                      <CheckCircle2 size={20} />
                                    </button>
                                    <button
                                      onClick={() =>
                                        setEditingRemarks((prev) => ({
                                          ...prev,
                                          [history._id]: false,
                                        }))
                                      }
                                      className="text-red-600 hover:text-red-800"
                                      title="Cancel"
                                    >
                                      <X size={20} />
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    onClick={() =>
                                      setEditingRemarks((prev) => ({
                                        ...prev,
                                        [history._id]: true,
                                      }))
                                    }
                                    className="text-blue-600 hover:text-blue-800"
                                    title="Edit Remarks"
                                  >
                                    <Edit size={20} />
                                  </button>
                                )}
                              </td>
                              {/* Submission Status Column */}
                              <td className="px-3 py-4 bg-blue-50 min-w-[120px]">
                                <span
                                  className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${submissionStatus.color === "green"
                                    ? "bg-green-100 text-green-800"
                                    : submissionStatus.color === "red"
                                      ? "bg-red-100 text-red-800"
                                      : "bg-gray-100 text-gray-800"
                                    }`}
                                >
                                  {submissionStatus.status}
                                </span>
                              </td>
                              {/* Admin Select Checkbox */}
                              {userRole === "admin" && (
                                <td className="px-3 py-4 w-12">
                                  {!isEmpty(history["col15"]) &&
                                    history["col15"].toString().trim() ===
                                    "Admin Done" ? (
                                    <div className="flex flex-col items-center">
                                      <input
                                        type="checkbox"
                                        className="h-4 w-4 rounded border-gray-300 text-green-600 bg-green-100"
                                        checked={true}
                                        disabled={true}
                                        title="Admin Done"
                                      />
                                      <span className="text-xs text-green-600 mt-1 text-center break-words">
                                        Done
                                      </span>
                                    </div>
                                  ) : (
                                    <div className="flex flex-col items-center">
                                      <input
                                        type="checkbox"
                                        className="h-4 w-4 rounded border-gray-300 text-green-600 focus:ring-green-500"
                                        checked={selectedHistoryItems.some(
                                          (item) => item._id === history._id
                                        )}
                                        onChange={() => {
                                          setSelectedHistoryItems((prev) =>
                                            prev.some(
                                              (item) => item._id === history._id
                                            )
                                              ? prev.filter(
                                                (item) =>
                                                  item._id !== history._id
                                              )
                                              : [...prev, history]
                                          );
                                        }}
                                      />
                                      <span className="text-xs text-gray-400 mt-1 text-center break-words">
                                        Mark Done
                                      </span>
                                    </div>
                                  )}
                                </td>
                              )}
                              <td className="px-3 py-4 min-w-[100px]">
                                <div className="text-sm font-medium text-gray-900 break-words">
                                  {history["col1"] || "—"}
                                </div>
                              </td>

                              {/* Name */}
                              <td className="px-3 py-4 min-w-[100px]">
                                <div className="text-sm text-gray-900 break-words">
                                  {history["col4"] || "—"}
                                </div>
                              </td>

                              {/* Task Description */}
                              <td className="px-3 py-4 min-w-[200px]">
                                <div className="text-sm text-gray-900 break-words">
                                  {history["col5"] || "—"}
                                </div>
                              </td>

                              {/* Status */}
                              <td className="px-3 py-4 bg-blue-50 min-w-[80px]">
                                <div className="text-sm text-gray-900 break-words">
                                  {history["col12"] || "—"}
                                </div>
                              </td>

                              {/* Remarks */}
                              <td className="px-3 py-4 bg-purple-50 min-w-[150px]">
                                <div className="text-sm text-gray-900 break-words">
                                  {history["col13"] || "—"}
                                </div>
                              </td>

                              {/* Task Start Date & Time */}
                              <td className="px-3 py-4 bg-yellow-50 min-w-[140px]">
                                <div className="text-sm text-gray-900 break-words">
                                  {history["col6"] ? (
                                    <div>
                                      <div className="font-medium break-words">
                                        {splitDateTime(history["col6"]).date}
                                      </div>
                                      <div className="text-xs font-semibold text-blue-600 break-words">
                                        {splitDateTime(history["col6"]).time}
                                      </div>
                                    </div>
                                  ) : (
                                    "—"
                                  )}
                                </div>
                              </td>

                              {/* Freq / Work Type */}
                              <td className="px-3 py-4 min-w-[110px]">
                                <div className="text-sm text-gray-900 break-words">
                                  {history["col7"] || "—"}
                                </div>
                                <span className={`mt-1 inline-flex px-2 py-0.5 text-[11px] font-semibold rounded-full ${getWorkTypeColor(history["col17"])}`}>
                                  {history["col17"] || "Task"}
                                </span>
                              </td>

                              {/* Actual Date & Time */}
                              <td className="px-3 py-4 bg-green-50 min-w-[140px]">
                                <div className="text-sm text-gray-900 break-words">
                                  {history["col10"] ? (
                                    <div>
                                      <div className="font-medium break-words">
                                        {formatActualDateTimeParts(history["col10"]).date}
                                      </div>
                                      {formatActualDateTimeParts(history["col10"]).time && (
                                        <div className="text-xs font-semibold text-green-700 break-words">
                                          {formatActualDateTimeParts(history["col10"]).time}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    "—"
                                  )}
                                </div>
                              </td>

                              {/* Attachment */}
                              <td className="px-3 py-4 min-w-[100px]">
                                {history["col14"] ? (
                                  <div className="flex gap-2 flex-wrap">
                                    {history["col14"].split(',').map(url => url.trim()).filter(Boolean).map((url, index) => (
                                      <a
                                        key={index}
                                        href={url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="relative group block w-14 h-14 rounded-xl overflow-hidden shadow-sm border border-gray-200 hover:shadow-md transition-all flex-shrink-0"
                                      >
                                        <img
                                          src={url}
                                          alt={`Attachment ${index + 1}`}
                                          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-110"
                                          onError={(e) => {
                                            e.target.onerror = null;
                                            if (url.match(/\.pdf|\.doc|\.xls|\.csv|\.txt|\.zip|\.rar/i)) {
                                              e.target.src = "https://img.icons8.com/color/48/document--v1.png";
                                            } else {
                                              e.target.src = "https://img.icons8.com/color/48/image.png";
                                            }
                                          }}
                                        />
                                        <div className="absolute inset-0 bg-black bg-opacity-0 group-hover:bg-opacity-20 transition-all flex items-center justify-center">
                                          <div className="text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow-md">
                                            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>
                                          </div>
                                        </div>
                                      </a>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="text-gray-400">
                                    No attachment
                                  </span>
                                )}
                              </td>

                              {/* Admin Done Column */}
                              {userRole === "admin" && (
                                <td className="px-3 py-4 bg-gray-50 min-w-[140px]">
                                  {!isEmpty(history["col15"]) &&
                                    history["col15"].toString().trim() ===
                                    "Admin Done" ? (
                                    <div className="text-sm text-gray-900 break-words">
                                      <div className="flex items-center">
                                        <div className="h-4 w-4 rounded border-gray-300 text-green-600 bg-green-100 mr-2 flex items-center justify-center">
                                          <span className="text-xs text-green-600">
                                            ✓
                                          </span>
                                        </div>
                                        <div className="flex flex-col">
                                          <div className="font-medium text-green-700 text-sm">
                                            Done
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="flex items-center text-gray-400 text-sm">
                                      <div className="h-4 w-4 rounded border-gray-300 mr-2"></div>
                                      <span>Pending</span>
                                    </div>
                                  )}
                                </td>
                              )}
                            </tr>
                          );
                        })}

                      </>
                    ) : (
                      <tr>
                        <td
                          colSpan={userRole === "admin" ? 16 : 14}
                          className="px-6 py-4 text-center text-gray-500"
                        >
                          {searchTerm ||
                            selectedMembers.length > 0 ||
                            startDate ||
                            endDate ||
                            selectedStatus
                            ? "No historical records matching your filters"
                            : "No completed records found"}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {filteredHistoryData.length > 0 && (
                <div className="flex flex-col sm:flex-row items-center justify-between gap-2 px-4 py-3 border-t border-purple-100 bg-white">
                  <p className="text-xs sm:text-sm text-gray-600">
                    Showing{" "}
                    <span className="font-semibold text-purple-700">
                      {(safeHistoryPage - 1) * ITEMS_PER_PAGE + 1}
                    </span>{" "}
                    to{" "}
                    <span className="font-semibold text-purple-700">
                      {Math.min(safeHistoryPage * ITEMS_PER_PAGE, filteredHistoryData.length)}
                    </span>{" "}
                    of{" "}
                    <span className="font-semibold text-purple-700">
                      {filteredHistoryData.length}
                    </span>{" "}
                    records (100/page)
                  </p>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setHistoryPage(1)}
                      disabled={safeHistoryPage <= 1}
                      className="px-2.5 py-1.5 rounded-lg border border-purple-200 text-xs font-semibold text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      « First
                    </button>
                    <button
                      type="button"
                      onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                      disabled={safeHistoryPage <= 1}
                      className="px-3 py-1.5 rounded-lg border border-purple-200 text-xs font-semibold text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Prev
                    </button>
                    <span className="px-3 py-1.5 rounded-lg bg-purple-600 text-white text-xs font-bold">
                      Page {safeHistoryPage} / {totalHistoryPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setHistoryPage((p) => Math.min(totalHistoryPages, p + 1))}
                      disabled={safeHistoryPage >= totalHistoryPages}
                      className="px-3 py-1.5 rounded-lg border border-purple-200 text-xs font-semibold text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Next
                    </button>
                    <button
                      type="button"
                      onClick={() => setHistoryPage(totalHistoryPages)}
                      disabled={safeHistoryPage >= totalHistoryPages}
                      className="px-2.5 py-1.5 rounded-lg border border-purple-200 text-xs font-semibold text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Last »
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              {/* Desktop Table View */}
              <div className="overflow-x-auto sticky top-0 max-h-[65vh] sm:max-h-[calc(100vh-250px)] overflow-y-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50 sticky top-0 z-40">
                    <tr>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider w-12 sticky left-0 z-50 bg-gray-50">
                        <input
                          type="checkbox"
                          className="h-4 w-4 rounded border-gray-300 text-purple-600 focus:ring-purple-500"
                          checked={
                            // Only consider enabled items for select all
                            filteredAccountData.filter((item) => {
                              const taskStatus = getTaskStatus(
                                item["col10"],
                                item["col15"],
                                item["col6"]
                              );
                              return (
                                taskStatus !== "Admin Done" &&
                                taskStatus !== "Done" &&
                                taskStatus !== "Disabled"
                              );
                            }).length > 0 &&
                            selectedItems.size ===
                            filteredAccountData.filter((item) => {
                              const taskStatus = getTaskStatus(
                                item["col10"],
                                item["col15"],
                                item["col6"]
                              );
                              return (
                                taskStatus !== "Admin Done" &&
                                taskStatus !== "Done" &&
                                taskStatus !== "Disabled"
                              );
                            }).length
                          }
                          onChange={handleSelectAllItems}
                        />
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider w-20 sticky left-12 z-50 bg-gray-50">
                        Task ID
                      </th>
                      {/* Status Column Header */}
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[80px]">
                        Status
                      </th>


                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[100px]">
                        Name
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[100px]">
                        Status
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[150px]">
                        Remarks
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[200px]">
                        Task Description
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider bg-yellow-50 min-w-[140px]">
                        Task Start Date & Time
                      </th>
                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[110px]">
                        Freq / Work Type
                      </th>


                      <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[120px]">
                        Upload Image
                        <span className="block normal-case text-[10px] font-normal text-gray-400">Max 10MB</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white divide-y divide-gray-200">
                    {displayedAccountData.map((account) => (
                      <MemoizedTaskRow
                        key={account._id}
                        account={account}
                        isSelected={selectedItems.has(account._id)}
                        additionalData={additionalData[account._id]}
                        remarksData={remarksData[account._id]}
                        onCheckboxClick={handleCheckboxClick}
                        onAdditionalDataChange={handleAdditionalDataChange}
                        onRemarksChange={handleRemarksChange}
                        onImageUpload={handleImageUpload}
                      />
                    ))}

                    {/* Empty state */}
                    {filteredAccountData.length === 0 && (
                      <tr>
                        <td
                          colSpan={14}
                          className="px-6 py-4 text-center text-gray-500"
                        >
                          {searchTerm ||
                            selectedMembers.length > 0 ||
                            startDate ||
                            endDate ||
                            selectedStatus
                            ? "No tasks matching your filters"
                            : "No tasks found for today, tomorrow, or past due dates"}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {filteredAccountData.length > 0 && (
                <div className="flex flex-col sm:flex-row items-center justify-between gap-2 px-4 py-3 border-t border-purple-100 bg-white">
                  <p className="text-xs sm:text-sm text-gray-600">
                    Showing{" "}
                    <span className="font-semibold text-purple-700">
                      {(safeCurrentPage - 1) * ITEMS_PER_PAGE + 1}
                    </span>{" "}
                    to{" "}
                    <span className="font-semibold text-purple-700">
                      {Math.min(safeCurrentPage * ITEMS_PER_PAGE, filteredAccountData.length)}
                    </span>{" "}
                    of{" "}
                    <span className="font-semibold text-purple-700">
                      {filteredAccountData.length}
                    </span>{" "}
                    tasks (100/page)
                  </p>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCurrentPage(1)}
                      disabled={safeCurrentPage <= 1}
                      className="px-2.5 py-1.5 rounded-lg border border-purple-200 text-xs font-semibold text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      « First
                    </button>
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={safeCurrentPage <= 1}
                      className="px-3 py-1.5 rounded-lg border border-purple-200 text-xs font-semibold text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Prev
                    </button>
                    <span className="px-3 py-1.5 rounded-lg bg-purple-600 text-white text-xs font-bold">
                      Page {safeCurrentPage} / {totalAccountPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.min(totalAccountPages, p + 1))}
                      disabled={safeCurrentPage >= totalAccountPages}
                      className="px-3 py-1.5 rounded-lg border border-purple-200 text-xs font-semibold text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Next
                    </button>
                    <button
                      type="button"
                      onClick={() => setCurrentPage(totalAccountPages)}
                      disabled={safeCurrentPage >= totalAccountPages}
                      className="px-2.5 py-1.5 rounded-lg border border-purple-200 text-xs font-semibold text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Last »
                    </button>
                  </div>
                </div>
              )}

            </>
          )}

          {/* Export Format Modal */}
          {showExportModal && (
            <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
              <div className="bg-white rounded-3xl p-8 max-w-lg w-full mx-4 shadow-2xl border border-purple-100 overflow-hidden">
                {/* Header */}
                <div className="mb-6">
                  <div className="flex items-center gap-3 mb-2">
                    <div className="p-3 rounded-2xl bg-purple-600 shadow-lg">
                      <Download className="h-6 w-6 text-white" />
                    </div>
                    <h2 className="text-2xl font-bold text-slate-800">
                      Export Data
                    </h2>
                  </div>
                  <p className="text-slate-500 text-sm ml-14">
                    Choose your preferred format to download the data
                  </p>
                </div>

                {/* Buttons */}
                <div className="space-y-4">
                  <button
                    type="button"
                    onClick={exportToExcel}
                    className="w-full rounded-2xl p-5 bg-emerald-600 hover:bg-emerald-700 text-white transition-all duration-200 shadow-lg hover:shadow-xl active:scale-95 transform cursor-pointer"
                  >
                    <div className="flex items-center justify-center gap-3">
                      <div className="text-2xl">📊</div>
                      <div className="text-left">
                        <div className="font-bold text-white text-lg">Export as Excel</div>
                        <div className="text-emerald-100 text-xs">CSV Format • Easy to use</div>
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={exportToPdf}
                    className="w-full rounded-2xl p-5 bg-rose-600 hover:bg-rose-700 text-white transition-all duration-200 shadow-lg hover:shadow-xl active:scale-95 transform cursor-pointer"
                  >
                    <div className="flex items-center justify-center gap-3">
                      <div className="text-2xl">📄</div>
                      <div className="text-left">
                        <div className="font-bold text-white text-lg">Export as PDF</div>
                        <div className="text-rose-100 text-xs">Professional Format • Print-ready</div>
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowExportModal(false)}
                    className="w-full rounded-2xl p-4 bg-slate-200 hover:bg-slate-300 text-slate-800 font-semibold transition-all duration-200 shadow-sm active:scale-95 transform mt-4 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>

                {/* Footer Note */}
                <div className="mt-6 p-4 rounded-xl bg-purple-50 border border-purple-100">
                  <p className="text-xs text-slate-600 text-center">
                    💡 <span className="font-semibold">Tip:</span> Choose Excel for spreadsheets or PDF for reports and printing
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Admin Mark Leave Modal */}
          {showLeaveModal && userRole === "admin" && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
              <div className="bg-white rounded-xl shadow-xl border border-purple-200 w-full max-w-md p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                  <h3 className="text-lg font-semibold text-purple-800">Mark Employee Leave</h3>
                  <button
                    type="button"
                    onClick={() => setShowLeaveModal(false)}
                    className="text-gray-400 hover:text-gray-600 text-xl leading-none"
                  >
                    &times;
                  </button>
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Select Person
                    </label>
                    <select
                      value={leavePerson}
                      onChange={(e) => setLeavePerson(e.target.value)}
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                    >
                      <option value="">-- Select Employee --</option>
                      {(membersList || []).map((member) => (
                        <option key={member} value={member}>
                          {member}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1">
                        From Date
                      </label>
                      <input
                        type="date"
                        value={leaveFromDate}
                        onChange={(e) => setLeaveFromDate(e.target.value)}
                        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-gray-700 mb-1">
                        To Date
                      </label>
                      <input
                        type="date"
                        value={leaveToDate}
                        onChange={(e) => setLeaveToDate(e.target.value)}
                        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Reason (Optional)
                    </label>
                    <input
                      type="text"
                      value={leaveReason}
                      onChange={(e) => setLeaveReason(e.target.value)}
                      placeholder="e.g. Sick Leave, Personal"
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
                    />
                  </div>

                  {leaveModalMsg && (
                    <div
                      className={`rounded-lg px-3 py-2 text-xs font-medium ${
                        leaveModalMsg.type === "success"
                          ? "bg-green-50 text-green-700 border border-green-200"
                          : "bg-red-50 text-red-700 border border-red-200"
                      }`}
                    >
                      {leaveModalMsg.text}
                    </div>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => setShowLeaveModal(false)}
                    disabled={markingLeave}
                    className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleApplyLeave}
                    disabled={markingLeave}
                    className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-lg hover:bg-purple-700 disabled:opacity-50"
                  >
                    {markingLeave ? "Saving..." : "Mark Leave"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </AdminLayout>
  );
}

export default AccountDataPage