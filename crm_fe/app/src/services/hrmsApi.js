import { api } from './api';

export const hrmsApi = {
  // Attendance
  getTodayAttendance: () => api.get('/hrms/attendance/today/'),
  checkIn: (payload = {}) => api.post('/hrms/attendance/check-in/', payload),
  checkOut: (payload = {}) => api.post('/hrms/attendance/check-out/', payload),
  listAttendance: (params = {}) => api.get('/hrms/attendance/', { params }),
  createAttendance: (payload) => api.post('/hrms/attendance/', payload),
  updateAttendance: (id, payload) => api.patch(`/hrms/attendance/${id}/`, payload),
  deleteAttendance: (id) => api.delete(`/hrms/attendance/${id}/`),
  getAttendanceReport: (params = {}) => api.get('/hrms/attendance/report/', { params }),

  // Leave Requests
  listLeaves: (params = {}) => api.get('/hrms/leave/', { params }),
  applyLeave: (payload) => api.post('/hrms/leave/', payload),
  approveLeave: (id, remark = '') => api.post(`/hrms/leave/${id}/approve/`, { remark }),
  rejectLeave: (id, remark = '') => api.post(`/hrms/leave/${id}/reject/`, { remark }),
  cancelLeave: (id, remark = '') => api.post(`/hrms/leave/${id}/cancel/`, { remark }),

  // Leave Types & Balances
  listLeaveTypes: () => api.get('/hrms/leave/types/'),
  createLeaveType: (payload) => api.post('/hrms/leave/types/', payload),
  updateLeaveType: (id, payload) => api.patch(`/hrms/leave/types/${id}/`, payload),
  deleteLeaveType: (id) => api.delete(`/hrms/leave/types/${id}/`),
  listLeaveBalances: (params = {}) => api.get('/hrms/leave/balances/', { params }),
  adjustLeaveBalance: (payload) => api.post('/hrms/leave/balances/adjust/', payload),

  // Staff list for HR/Admin selectors
  listStaff: (params = {}) => api.get('/admin/users/', { params: { pageSize: 200, ...params } }),
};
