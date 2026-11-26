"use client"
import { useCallback, useEffect, useState, useMemo } from "react";
import { format } from 'date-fns';
import { supabase } from '../lib/supabaseClient';
import { Search, ChevronDown, Filter, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Pencil, Trash2, X, Loader2 } from "lucide-react";

export default function DelegationPage({
    searchTerm,
    nameFilter,
    freqFilter,
    setNameFilter,
    setFreqFilter,
    currentUser,
    userRole,
    delegationTasks: propDelegationTasks,
    setDelegationTasks: propSetDelegationTasks,
    delegationLoading: propLoading
}) {
    const [delegationTasks, setDelegationTasks] = useState(propDelegationTasks || []);
    const [loading, setLoading] = useState(propLoading || false);
    const [error, setError] = useState(null);
    const [sortConfig, setSortConfig] = useState({ key: null, direction: 'asc' });
    const [currentPage, setCurrentPage] = useState(1);
    const [itemsPerPage, setItemsPerPage] = useState(10);
    const [dropdownOpen, setDropdownOpen] = useState({
        name: false,
        frequency: false
    });
    const [editingTask, setEditingTask] = useState(null);
    const [editForm, setEditForm] = useState({
        Department: "",
        GivenBy: "",
        Name: "",
        TaskDescription: "",
        StartDate: "",
        Freq: "one-time",
        Reminders: "true",
        Attachment: "false"
    });
    const [savingEdit, setSavingEdit] = useState(false);
    const [deletingTask, setDeletingTask] = useState(null);
    const [deletingInProgress, setDeletingInProgress] = useState(false);
    const [actionMessage, setActionMessage] = useState(null);

    // Format date helper function
    const formatDate = useCallback((dateValue) => {
        if (!dateValue) return "";
        try {
            const date = new Date(dateValue);
            return isNaN(date.getTime()) ? dateValue : format(date, 'dd/MM/yyyy HH:mm');
        } catch {
            return dateValue;
        }
    }, []);

    // Sync with propDelegationTasks if passed from parent
    useEffect(() => {
        if (propDelegationTasks !== undefined && Array.isArray(propDelegationTasks)) {
            setDelegationTasks(propDelegationTasks);
        }
    }, [propDelegationTasks]);

    // Fetch data directly from Supabase Database 'Delegation' table (only if not provided by parent)
    const fetchData = useCallback(async () => {
        if (!currentUser || !userRole || propDelegationTasks !== undefined) return;

        try {
            setLoading(true);
            setError(null);

            const activeRole = (userRole || sessionStorage.getItem('role') || 'user').toLowerCase().trim();
            const isAdmin = activeRole === 'admin';

            // LOW EGRESS: select only required columns and limit
            let query = supabase
                .from('Delegation')
                .select('"Task ID", "Timestamp", "Department", "Given By", "Name", "Task Description", "Task Start Date", "Freq", "Enable Reminders", "Require Attachment"')
                .order('Task ID', { ascending: false })
                .limit(1000);

            // Admin: overall delegation tasks from all users
            // Regular user: only their own tasks (assigned to them or given by them)
            if (!isAdmin && currentUser) {
                const u = currentUser.trim();
                query = query.or(`Name.ilike.${u},"Given By".ilike.${u}`);
            }

            const { data, error: dbError } = await query;
            if (dbError) throw dbError;

            if (data && Array.isArray(data)) {
                const transformedData = data.map((row, rowIndex) => ({
                    _id: `delegation_${row['Task ID'] || rowIndex}_${rowIndex}`,
                    _rowIndex: rowIndex + 2,
                    Timestamp: row['Timestamp'] || "",
                    'Task ID': row['Task ID'] || "",
                    Department: row['Department'] || "",
                    'Given By': row['Given By'] || "",
                    Name: row['Name'] || "",
                    'Task Description': row['Task Description'] || row['description'] || "",
                    'Task Start Date': row['Task Start Date'] || row['Planned Date'] || "",
                    Freq: row['Freq'] || row['Frequency'] || "one-time",
                    'Enable Reminders': row['Enable Reminders'] !== undefined ? String(row['Enable Reminders']) : "true",
                    'Require Attachment': row['Require Attachment'] !== undefined ? String(row['Require Attachment']) : "false",
                }));

                let filteredData;
                if (isAdmin) {
                    filteredData = transformedData;
                } else {
                    const currentUserLower = currentUser.toLowerCase().trim();
                    filteredData = transformedData.filter(task => {
                        const taskName = (task.Name || '').toString().toLowerCase().trim();
                        const taskGivenBy = (task['Given By'] || '').toString().toLowerCase().trim();
                        return taskName === currentUserLower || taskGivenBy === currentUserLower;
                    });
                }

                setDelegationTasks(filteredData);
            } else {
                setDelegationTasks([]);
            }
        } catch (err) {
            console.error("Supabase Delegation fetch error:", err);
            setError(err.message || "Failed to load delegation data from database");
        } finally {
            setLoading(false);
        }
    }, [currentUser, userRole]);

    // Sort function
    const requestSort = useCallback((key) => {
        if (loading) return;
        setSortConfig(prev => ({
            key,
            direction: prev.key === key && prev.direction === 'asc' ? 'desc' : 'asc'
        }));
    }, [loading]);

    // Dropdown toggle
    const toggleDropdown = useCallback((dropdown) => {
        setDropdownOpen(prev => ({
            ...prev,
            [dropdown]: !prev[dropdown]
        }));
    }, []);

    // Filter handlers
    const handleNameFilterSelect = useCallback((name) => {
        setNameFilter(name);
        setDropdownOpen(prev => ({ ...prev, name: false }));
    }, [setNameFilter]);

    const handleFrequencyFilterSelect = useCallback((freq) => {
        setFreqFilter(freq);
        setDropdownOpen(prev => ({ ...prev, frequency: false }));
    }, [setFreqFilter]);

    const clearNameFilter = useCallback(() => {
        setNameFilter('');
        setDropdownOpen(prev => ({ ...prev, name: false }));
    }, [setNameFilter]);

    const clearFrequencyFilter = useCallback(() => {
        setFreqFilter('');
        setDropdownOpen(prev => ({ ...prev, frequency: false }));
    }, [setFreqFilter]);

    // Memoized derived data
    const { allNames, allFrequencies, filteredTasks } = useMemo(() => {
        const names = [...new Set(delegationTasks.map(task => task.Name))]
            .filter(name => name?.trim());

        const freqs = [...new Set(delegationTasks.map(task => task.Freq))]
            .filter(freq => freq?.trim());

        const filtered = delegationTasks
            .filter(task => {
                const nameMatch = !nameFilter || task.Name === nameFilter;
                const freqMatch = !freqFilter || task.Freq === freqFilter;
                const searchMatch = !searchTerm || Object.values(task).some(
                    value => value?.toString().toLowerCase().includes(searchTerm.toLowerCase())
                );
                return nameMatch && freqMatch && searchMatch;
            })
            .sort((a, b) => {
                if (!sortConfig.key) return 0;
                const aValue = a[sortConfig.key] || '';
                const bValue = b[sortConfig.key] || '';
                return sortConfig.direction === 'asc'
                    ? aValue.localeCompare(bValue)
                    : bValue.localeCompare(aValue);
            });

        return { allNames: names, allFrequencies: freqs, filteredTasks: filtered };
    }, [delegationTasks, nameFilter, freqFilter, searchTerm, sortConfig]);

    // Pagination reset
    useEffect(() => {
        setCurrentPage(1);
    }, [searchTerm, nameFilter, freqFilter, itemsPerPage]);

    const totalDelegationItems = filteredTasks.length;
    const totalDelegationPages = Math.ceil(totalDelegationItems / itemsPerPage) || 1;
    const validDelegationCurrentPage = Math.min(Math.max(1, currentPage), totalDelegationPages);
    const delegationStartIndex = (validDelegationCurrentPage - 1) * itemsPerPage;
    const delegationEndIndex = Math.min(delegationStartIndex + itemsPerPage, totalDelegationItems);
    const paginatedDelegationTasks = useMemo(() => {
        return filteredTasks.slice(delegationStartIndex, delegationStartIndex + itemsPerPage);
    }, [filteredTasks, delegationStartIndex, itemsPerPage]);

    const getPageNumbers = (current, total) => {
        const pages = [];
        const maxVisible = 5;
        if (total <= maxVisible) {
            for (let i = 1; i <= total; i++) pages.push(i);
        } else {
            if (current <= 3) {
                pages.push(1, 2, 3, 4, '...', total);
            } else if (current >= total - 2) {
                pages.push(1, '...', total - 3, total - 2, total - 1, total);
            } else {
                pages.push(1, '...', current - 1, current, current + 1, '...', total);
            }
        }
        return pages;
    };

    // Table columns config
    const columns = useMemo(() => [
        { key: 'Timestamp', label: 'Timestamp' },
        { key: 'Task ID', label: 'Task ID' },
        { key: 'Department', label: 'Department' },
        { key: 'Given By', label: 'Given By' },
        { key: 'Name', label: 'Name' },
        { key: 'Task Description', label: 'Task Description', minWidth: 'min-w-[300px]' },
        { key: 'Task Start Date', label: 'Start Date', bg: 'bg-yellow-50' },
        { key: 'Freq', label: 'Frequency' },
        { key: 'Enable Reminders', label: 'Reminders' },
        { key: 'Require Attachment', label: 'Attachment' },
        { key: null, label: 'Actions' },
    ], []);

    const showToastMessage = useCallback((type, text) => {
        setActionMessage({ type, text });
        setTimeout(() => {
            setActionMessage(prev => (prev && prev.text === text ? null : prev));
        }, 3500);
    }, []);

    const updateTasksState = useCallback((updater) => {
        setDelegationTasks(updater);
        if (propSetDelegationTasks) {
            propSetDelegationTasks(updater);
        }
    }, [propSetDelegationTasks]);

    const openEditModal = useCallback((task) => {
        setEditingTask(task);
        setEditForm({
            Department: task.Department || "",
            GivenBy: task['Given By'] || "",
            Name: task.Name || "",
            TaskDescription: task['Task Description'] || "",
            StartDate: task['Task Start Date'] || "",
            Freq: task.Freq || "one-time",
            Reminders: String(task['Enable Reminders'] ?? "true"),
            Attachment: String(task['Require Attachment'] ?? "false")
        });
    }, []);

    const handleSaveEdit = async (e) => {
        e.preventDefault();
        if (!editingTask || savingEdit) return;
        const taskId = editingTask['Task ID'];
        if (taskId === undefined || taskId === null || taskId === "") {
            showToastMessage("error", "Cannot update task: missing Task ID.");
            return;
        }
        if (!editForm.TaskDescription.trim()) {
            showToastMessage("error", "Task Description cannot be empty.");
            return;
        }

        setSavingEdit(true);
        try {
            const payload = {
                Department: editForm.Department.trim(),
                'Given By': editForm.GivenBy.trim(),
                Name: editForm.Name.trim(),
                'Task Description': editForm.TaskDescription.trim(),
                'Task Start Date': editForm.StartDate.trim(),
                Freq: editForm.Freq,
                'Enable Reminders': editForm.Reminders,
                'Require Attachment': editForm.Attachment
            };

            const { error: updateError } = await supabase
                .from('Delegation')
                .update(payload)
                .eq('Task ID', taskId);

            if (updateError) throw updateError;

            updateTasksState(prev =>
                prev.map(t =>
                    t['Task ID'] === taskId
                        ? { ...t, ...payload }
                        : t
                )
            );
            setEditingTask(null);
            showToastMessage("success", "Delegation task updated successfully.");
        } catch (err) {
            console.error("Failed to update delegation task:", err);
            showToastMessage("error", err.message || "Failed to update delegation task.");
        } finally {
            setSavingEdit(false);
        }
    };

    const handleConfirmDelete = async () => {
        if (!deletingTask || deletingInProgress) return;
        const taskId = deletingTask['Task ID'];
        if (taskId === undefined || taskId === null || taskId === "") {
            showToastMessage("error", "Cannot delete task: missing Task ID.");
            return;
        }

        setDeletingInProgress(true);
        try {
            const { error: deleteError } = await supabase
                .from('Delegation')
                .delete()
                .eq('Task ID', taskId);

            if (deleteError) throw deleteError;

            updateTasksState(prev => prev.filter(t => t['Task ID'] !== taskId));
            setDeletingTask(null);
            showToastMessage("success", "Delegation task deleted successfully.");
        } catch (err) {
            console.error("Failed to delete delegation task:", err);
            showToastMessage("error", err.message || "Failed to delete delegation task.");
        } finally {
            setDeletingInProgress(false);
        }
    };

    // Fetch data on mount ONLY if tasks were not provided by parent component
    useEffect(() => {
        if (propDelegationTasks === undefined) {
            fetchData();
        }
    }, [fetchData, propDelegationTasks]);

    if (!currentUser || !userRole) {
        return (
            <div className="mt-4 bg-yellow-50 p-4 rounded-md text-yellow-800 text-center">
                Loading delegation tasks...
            </div>
        );
    }

    return (
        <div className="mt-4 rounded-lg border border-purple-200 shadow-md bg-white overflow-hidden">
            <div className="bg-gradient-to-r from-purple-50 to-pink-50 border-b border-purple-100 p-4">
                <h2 className="text-purple-700 font-medium">
                    {userRole === 'admin' ? 'All Delegation Tasks' : 'My Delegation Tasks'}
                </h2>
                <p className="text-purple-600 text-sm">
                    {userRole === 'admin'
                        ? `Showing ${filteredTasks.length} delegation tasks from all users`
                        : `Showing ${filteredTasks.length} delegation tasks for ${currentUser}`
                    }
                </p>
            </div>

            {error && (
                <div className="p-4 bg-red-50 text-red-800 text-center">
                    {error}{" "}
                    <button
                        onClick={fetchData}
                        className="underline ml-2 hover:text-red-600"
                    >
                        Try again
                    </button>
                </div>
            )}

            <div className="overflow-x-auto" style={{ maxHeight: 'calc(100vh - 220px)' }}>
                <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gray-50 sticky top-0 z-20">
                        <tr>
                            {columns.map((column) => (
                                <th
                                    key={column.label}
                                    className={`px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider ${column.bg || ''} ${column.minWidth || ''} ${column.key ? 'cursor-pointer hover:bg-gray-100' : ''}`}
                                    onClick={() => requestSort(column.key)}
                                >
                                    <div className="flex items-center">
                                        {column.label}
                                        {sortConfig.key === column.key && (
                                            <span className="ml-1">
                                                {sortConfig.direction === 'asc' ? '↑' : '↓'}
                                            </span>
                                        )}
                                    </div>
                                </th>
                            ))}
                        </tr>
                    </thead>

                    <tbody className="bg-white divide-y divide-gray-200">
                        {loading ? (
                            <tr>
                                <td colSpan={columns.length} className="px-6 py-12 text-center">
                                    <div className="flex justify-center">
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
                                            <p className="luxury-text-title">Loading delegation data...</p>
                                            <p className="luxury-text-subtitle">Syncing with Database</p>
                                        </div>
                                    </div>
                                </td>
                            </tr>
                        ) : filteredTasks.length > 0 ? (
                            paginatedDelegationTasks.map((task) => (
                                <tr key={task._id} className="hover:bg-gray-50">
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                        {task.Timestamp || "—"}
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                                        {task['Task ID'] || "—"}
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                        {task.Department || "—"}
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                        {task['Given By'] || "—"}
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                        {task.Name || "—"}
                                    </td>
                                    <td className="px-6 py-4 text-sm text-gray-500 min-w-[300px] max-w-[400px]">
                                        <div className="whitespace-normal break-words">
                                            {task['Task Description'] || "—"}
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500 bg-yellow-50">
                                        {task['Task Start Date'] || "—"}
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                        <span className={`px-2 py-1 rounded-full text-xs ${task.Freq === 'Daily' ? 'bg-blue-100 text-blue-800' :
                                            task.Freq === 'Weekly' ? 'bg-green-100 text-green-800' :
                                                task.Freq === 'Monthly' ? 'bg-purple-100 text-purple-800' :
                                                    'bg-gray-100 text-gray-800'
                                            }`}>
                                            {task.Freq || "—"}
                                        </span>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                        {task['Enable Reminders'] || "—"}
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                        {task['Require Attachment'] || "—"}
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                        <div className="flex items-center gap-2">
                                            <button
                                                type="button"
                                                onClick={() => openEditModal(task)}
                                                title="Edit task"
                                                className="p-1.5 rounded-md text-purple-600 hover:bg-purple-50 hover:text-purple-800 transition-colors"
                                            >
                                                <Pencil size={16} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setDeletingTask(task)}
                                                title="Delete task"
                                                className="p-1.5 rounded-md text-red-600 hover:bg-red-50 hover:text-red-800 transition-colors"
                                            >
                                                <Trash2 size={16} />
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            ))
                        ) : (
                            <tr>
                                <td colSpan={columns.length} className="px-6 py-4 text-center text-gray-500">
                                    {searchTerm || nameFilter || freqFilter
                                        ? "No delegation tasks matching your filters"
                                        : userRole === 'admin' ? "No delegation tasks available" : "No delegation tasks assigned to you"}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>

            {/* Pagination Controls */}
            {!loading && filteredTasks.length > 0 && (
                <div className="flex flex-col sm:flex-row items-center justify-between gap-4 px-6 py-4 bg-gray-50 border-t border-purple-100 text-sm">
                    <div className="flex flex-wrap items-center gap-3 text-gray-600">
                        <span>
                            Showing <strong className="font-semibold text-gray-800">{totalDelegationItems > 0 ? delegationStartIndex + 1 : 0}</strong> to{" "}
                            <strong className="font-semibold text-gray-800">{delegationEndIndex}</strong> of{" "}
                            <strong className="font-semibold text-gray-800">{totalDelegationItems}</strong> tasks
                        </span>
                        <div className="flex items-center gap-1.5 ml-2">
                            <span className="text-gray-500 text-xs">Rows per page:</span>
                            <select
                                value={itemsPerPage}
                                onChange={(e) => {
                                    setItemsPerPage(Number(e.target.value));
                                    setCurrentPage(1);
                                }}
                                className="bg-white border border-gray-300 rounded px-2 py-1 text-xs text-gray-700 font-medium focus:outline-none focus:ring-1 focus:ring-purple-500 cursor-pointer"
                            >
                                <option value={10}>10</option>
                                <option value={25}>25</option>
                                <option value={50}>50</option>
                                <option value={100}>100</option>
                            </select>
                        </div>
                    </div>

                    <div className="flex items-center gap-1">
                        <button
                            onClick={() => setCurrentPage(1)}
                            disabled={validDelegationCurrentPage === 1}
                            title="First Page"
                            className="p-1.5 rounded border border-gray-200 bg-white text-gray-600 hover:bg-purple-50 hover:text-purple-700 disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-gray-600 disabled:cursor-not-allowed transition-colors"
                        >
                            <ChevronsLeft size={16} />
                        </button>
                        <button
                            onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                            disabled={validDelegationCurrentPage === 1}
                            title="Previous Page"
                            className="p-1.5 rounded border border-gray-200 bg-white text-gray-600 hover:bg-purple-50 hover:text-purple-700 disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-gray-600 disabled:cursor-not-allowed transition-colors"
                        >
                            <ChevronLeft size={16} />
                        </button>

                        <div className="flex items-center gap-1 mx-1">
                            {getPageNumbers(validDelegationCurrentPage, totalDelegationPages).map((page, index) => (
                                page === '...' ? (
                                    <span key={`dots-${index}`} className="px-2 py-1 text-gray-400 text-xs select-none">...</span>
                                ) : (
                                    <button
                                        key={`page-${page}`}
                                        onClick={() => setCurrentPage(page)}
                                        className={`min-w-[32px] h-8 px-2 text-xs font-medium rounded transition-colors ${
                                            validDelegationCurrentPage === page
                                                ? "bg-purple-600 text-white shadow-sm"
                                                : "bg-white border border-gray-200 text-gray-700 hover:bg-purple-50 hover:text-purple-700"
                                        }`}
                                    >
                                        {page}
                                    </button>
                                )
                            ))}
                        </div>

                        <button
                            onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalDelegationPages))}
                            disabled={validDelegationCurrentPage === totalDelegationPages}
                            title="Next Page"
                            className="p-1.5 rounded border border-gray-200 bg-white text-gray-600 hover:bg-purple-50 hover:text-purple-700 disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-gray-600 disabled:cursor-not-allowed transition-colors"
                        >
                            <ChevronRight size={16} />
                        </button>
                        <button
                            onClick={() => setCurrentPage(totalDelegationPages)}
                            disabled={validDelegationCurrentPage === totalDelegationPages}
                            title="Last Page"
                            className="p-1.5 rounded border border-gray-200 bg-white text-gray-600 hover:bg-purple-50 hover:text-purple-700 disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-gray-600 disabled:cursor-not-allowed transition-colors"
                        >
                            <ChevronsRight size={16} />
                        </button>
                    </div>
                </div>
            )}

            {/* Toast Notification */}
            {actionMessage && (
                <div
                    className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-lg shadow-lg border text-sm font-medium flex items-center gap-2 ${
                        actionMessage.type === "error"
                            ? "bg-red-50 text-red-800 border-red-200"
                            : "bg-green-50 text-green-800 border-green-200"
                    }`}
                >
                    <span>{actionMessage.text}</span>
                    <button
                        type="button"
                        onClick={() => setActionMessage(null)}
                        className="ml-2 text-current opacity-70 hover:opacity-100"
                    >
                        <X size={14} />
                    </button>
                </div>
            )}

            {/* Edit Delegation Task Modal */}
            {editingTask && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                    <div className="bg-white rounded-xl shadow-xl border border-purple-200 w-full max-w-2xl max-h-[90vh] overflow-y-auto">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-purple-100 bg-gradient-to-r from-purple-50 to-pink-50">
                            <div>
                                <h3 className="text-lg font-semibold text-purple-800">
                                    Edit Delegation Task
                                </h3>
                                <p className="text-xs text-purple-600">
                                    Task ID: {editingTask['Task ID']}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => !savingEdit && setEditingTask(null)}
                                className="p-1 rounded-md text-gray-500 hover:text-gray-700 hover:bg-white/60"
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <form onSubmit={handleSaveEdit} className="p-6 space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Department
                                    </label>
                                    <input
                                        type="text"
                                        value={editForm.Department}
                                        onChange={(e) => setEditForm(prev => ({ ...prev, Department: e.target.value }))}
                                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Given By
                                    </label>
                                    <input
                                        type="text"
                                        value={editForm.GivenBy}
                                        onChange={(e) => setEditForm(prev => ({ ...prev, GivenBy: e.target.value }))}
                                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Name (Assignee)
                                    </label>
                                    <input
                                        type="text"
                                        value={editForm.Name}
                                        onChange={(e) => setEditForm(prev => ({ ...prev, Name: e.target.value }))}
                                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500"
                                    />
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-gray-700 mb-1">
                                    Task Description <span className="text-red-500">*</span>
                                </label>
                                <textarea
                                    rows={3}
                                    required
                                    value={editForm.TaskDescription}
                                    onChange={(e) => setEditForm(prev => ({ ...prev, TaskDescription: e.target.value }))}
                                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500"
                                />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Start Date
                                    </label>
                                    <input
                                        type="text"
                                        placeholder="DD/MM/YYYY"
                                        value={editForm.StartDate}
                                        onChange={(e) => setEditForm(prev => ({ ...prev, StartDate: e.target.value }))}
                                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Frequency
                                    </label>
                                    <select
                                        value={editForm.Freq}
                                        onChange={(e) => setEditForm(prev => ({ ...prev, Freq: e.target.value }))}
                                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white"
                                    >
                                        {!["one-time", "critical", "urgent"].includes(editForm.Freq) && editForm.Freq && (
                                            <option value={editForm.Freq}>{editForm.Freq}</option>
                                        )}
                                        <option value="one-time">One Time</option>
                                        <option value="critical">Critical</option>
                                        <option value="urgent">Urgent</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Reminders
                                    </label>
                                    <select
                                        value={editForm.Reminders}
                                        onChange={(e) => setEditForm(prev => ({ ...prev, Reminders: e.target.value }))}
                                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white"
                                    >
                                        {!["Yes", "No", "true", "false"].includes(editForm.Reminders) && editForm.Reminders && (
                                            <option value={editForm.Reminders}>{editForm.Reminders}</option>
                                        )}
                                        <option value="Yes">Yes</option>
                                        <option value="No">No</option>
                                        <option value="true">true</option>
                                        <option value="false">false</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Attachment
                                    </label>
                                    <select
                                        value={editForm.Attachment}
                                        onChange={(e) => setEditForm(prev => ({ ...prev, Attachment: e.target.value }))}
                                        className="w-full px-3 py-2 text-sm border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white"
                                    >
                                        {!["Yes", "No", "true", "false"].includes(editForm.Attachment) && editForm.Attachment && (
                                            <option value={editForm.Attachment}>{editForm.Attachment}</option>
                                        )}
                                        <option value="Yes">Yes</option>
                                        <option value="No">No</option>
                                        <option value="true">true</option>
                                        <option value="false">false</option>
                                    </select>
                                </div>
                            </div>

                            <div className="flex justify-end gap-3 pt-4 border-t border-gray-100">
                                <button
                                    type="button"
                                    disabled={savingEdit}
                                    onClick={() => setEditingTask(null)}
                                    className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={savingEdit}
                                    className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-md hover:bg-purple-700 disabled:opacity-50 flex items-center gap-2"
                                >
                                    {savingEdit && <Loader2 size={16} className="animate-spin" />}
                                    {savingEdit ? "Saving..." : "Save Changes"}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Delete Confirmation Modal */}
            {deletingTask && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                    <div className="bg-white rounded-xl shadow-xl border border-red-200 w-full max-w-md overflow-hidden">
                        <div className="px-6 py-4 bg-red-50 border-b border-red-100 flex items-center justify-between">
                            <h3 className="text-lg font-semibold text-red-800">
                                Delete Delegation Task
                            </h3>
                            <button
                                type="button"
                                onClick={() => !deletingInProgress && setDeletingTask(null)}
                                className="p-1 rounded-md text-red-500 hover:text-red-700 hover:bg-red-100"
                            >
                                <X size={20} />
                            </button>
                        </div>
                        <div className="p-6">
                            <p className="text-sm text-gray-700 mb-3">
                                Are you sure you want to permanently delete this delegation task?
                            </p>
                            <div className="p-3 bg-gray-50 rounded-lg border border-gray-200 text-xs text-gray-600 space-y-1">
                                <div>
                                    <span className="font-semibold text-gray-800">Task ID:</span>{" "}
                                    {deletingTask['Task ID']}
                                </div>
                                <div>
                                    <span className="font-semibold text-gray-800">Assignee:</span>{" "}
                                    {deletingTask.Name || "—"}
                                </div>
                                <div>
                                    <span className="font-semibold text-gray-800">Description:</span>{" "}
                                    {deletingTask['Task Description'] || "—"}
                                </div>
                            </div>
                            <div className="flex justify-end gap-3 mt-6">
                                <button
                                    type="button"
                                    disabled={deletingInProgress}
                                    onClick={() => setDeletingTask(null)}
                                    className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    disabled={deletingInProgress}
                                    onClick={handleConfirmDelete}
                                    className="px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-md hover:bg-red-700 disabled:opacity-50 flex items-center gap-2"
                                >
                                    {deletingInProgress && <Loader2 size={16} className="animate-spin" />}
                                    {deletingInProgress ? "Deleting..." : "Delete"}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}