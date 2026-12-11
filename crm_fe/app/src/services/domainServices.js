import { api } from './api';

// ── CRM ──────────────────────────────────────────────────────────────────
// Graph parity: Lead Data Operations, Notes & Discussions, Stage & Task
// Kanban, Lead Detail Workspace (users/products/files), Custom Form Builder.

export const crmService = {
  // Leads (existing — preserved)
  getLeads: (query) => api.get('/crm/leads/', { query }),
  getLead: (id) => api.get(`/crm/leads/${id}/`),
  createLead: (data) => api.post('/crm/leads/', data),
  updateLead: (id, data) => api.patch(`/crm/leads/${id}/`, data),
  deleteLead: (id) => api.delete(`/crm/leads/${id}/`),
  // Leads — bulk / pin (graph: deleteAllLeads, pinLead, togglePinLead)
  bulkDeleteLeads: (ids) => api.post('/crm/leads/bulk-delete/', { ids }),
  pinLead: (id) => api.post(`/crm/leads/${id}/pin/`),
  unpinLead: (id) => api.post(`/crm/leads/${id}/unpin/`),
  // Lead users & products (graph: addUser/editUser, addProduct/editProduct)
  getLeadUsers: (leadId) => api.get(`/crm/leads/${leadId}/users/`),
  addLeadUser: (leadId, data) => api.post(`/crm/leads/${leadId}/users/`, data),
  updateLeadUser: (leadId, userId, data) => api.patch(`/crm/leads/${leadId}/users/${userId}/`, data),
  getLeadProducts: (leadId) => api.get(`/crm/leads/${leadId}/products/`),
  addLeadProduct: (leadId, data) => api.post(`/crm/leads/${leadId}/products/`, data),
  updateLeadProduct: (leadId, productId, data) => api.patch(`/crm/leads/${leadId}/products/${productId}/`, data),
  // Sources & emails (graph: addSource, sendEmail, toggleRecipient)
  getLeadSources: (leadId) => api.get(`/crm/leads/${leadId}/sources/`),
  addLeadSource: (leadId, data) => api.post(`/crm/leads/${leadId}/sources/`, data),
  sendLeadEmail: (leadId, data) => api.post(`/crm/leads/${leadId}/emails/`, data),
  // Discussion & notes (graph: DiscussionNotesTab + 8 handlers)
  getDiscussionThreads: (leadId) => api.get(`/crm/leads/${leadId}/threads/`),
  sendThreadMessage: (leadId, threadId, data) => api.post(`/crm/leads/${leadId}/threads/${threadId}/messages/`, data),
  logCallAction: (leadId, data) => api.post(`/crm/leads/${leadId}/calls/`, data),
  logMailAction: (leadId, data) => api.post(`/crm/leads/${leadId}/emails/`, data),
  saveNote: (leadId, data) => api.post(`/crm/leads/${leadId}/notes/`, data),
  // Files (graph: handleUploadFiles/handleViewFile/handleDownloadFile/handleRemoveFile)
  getLeadFiles: (leadId) => api.get(`/crm/leads/${leadId}/files/`),
  uploadLeadFiles: (leadId, data) => api.post(`/crm/leads/${leadId}/files/`, data),
  deleteLeadFile: (leadId, fileId) => api.delete(`/crm/leads/${leadId}/files/${fileId}/`),
  // Tasks (existing get/create — preserved; graph adds update/delete/stages)
  getTasks: (query) => api.get('/crm/tasks/', { query }),
  createTask: (data) => api.post('/crm/tasks/', data),
  updateTask: (id, data) => api.patch(`/crm/tasks/${id}/`, data),
  deleteTask: (id) => api.delete(`/crm/tasks/${id}/`),
  getStageTasks: () => api.get('/crm/stage-tasks/'),
  saveStageTasks: (data) => api.post('/crm/stage-tasks/', data),
  // Form builder (graph: FIELD_LIBRARY, createField, sections)
  getLeadForms: () => api.get('/crm/forms/'),
  getLeadForm: (id) => api.get(`/crm/forms/${id}/`),
  saveLeadForm: (data) => api.post('/crm/forms/', data),
  updateLeadForm: (id, data) => api.patch(`/crm/forms/${id}/`, data),
  deleteLeadForm: (id) => api.delete(`/crm/forms/${id}/`),
};

// ── Sales pipeline ───────────────────────────────────────────────────────

export const salesService = {
  // Existing — preserved
  getEstimates: (query) => api.get('/sales/estimates/', { query }),
  createEstimate: (data) => api.post('/sales/estimates/', data),
  updateEstimate: (id, data) => api.patch(`/sales/estimates/${id}/`, data),
  convertEstimateToQuotation: (id) => api.post(`/sales/estimates/${id}/convert-to-quotation/`),
  getQuotations: (query) => api.get('/sales/quotations/', { query }),
  getOrders: (query) => api.get('/sales/orders/', { query }),
  getInvoices: (query) => api.get('/sales/invoices/', { query }),
  getPayments: (query) => api.get('/sales/payments/', { query }),
  createInvoice: (data) => api.post('/sales/invoices/', data),
  // Full document pipeline: Quotation → Order → Invoice → Challan → Payment → Return
  createQuotation: (data) => api.post('/sales/quotations/', data),
  updateQuotationStatus: (id, status) => api.patch(`/sales/quotations/${id}/`, { status }),
  convertQuotationToOrder: (id) => api.post(`/sales/quotations/${id}/convert-to-order/`),
  createOrder: (data) => api.post('/sales/orders/', data),
  updateOrderStage: (id, stage) => api.patch(`/sales/orders/${id}/`, { stage }),
  convertOrderToChallan: (id) => api.post(`/sales/orders/${id}/convert-to-challan/`),
  convertOrderToInvoice: (id) => api.post(`/sales/orders/${id}/convert-to-invoice/`),
  updateInvoiceStatus: (id, status) => api.patch(`/sales/invoices/${id}/`, { status }),
  getChallans: (query) => api.get('/sales/challans/', { query }),
  sendChallan: (id, data) => api.post(`/sales/challans/${id}/send/`, data),
  recordPaymentIn: (data) => api.post('/sales/payments/', data),
  getReturns: (query) => api.get('/sales/returns/', { query }),
  createSalesReturn: (data) => api.post('/sales/returns/', data),
  getCustomerLedger: (customerId) => api.get(`/sales/customers/${customerId}/ledger/`),
  getInvoiceOutstanding: (invoiceId) => api.get(`/sales/invoices/${invoiceId}/outstanding/`),
};

// ── Purchase pipeline ────────────────────────────────────────────────────

export const purchaseService = {
  getVendors: (query) => api.get('/purchase/vendors/', { query }),
  getPurchaseOrders: (query) => api.get('/purchase/orders/', { query }),
  createPurchaseOrder: (data) => api.post('/purchase/orders/', data),
  getPurchaseBills: (query) => api.get('/purchase/bills/', { query }),
  createPurchaseBill: (data) => api.post('/purchase/bills/', data),
  recordPaymentOut: (data) => api.post('/purchase/payments/', data),
  getPaymentsOut: (query) => api.get('/purchase/payments/', { query }),
  getPurchaseReturns: (query) => api.get('/purchase/returns/', { query }),
  createPurchaseReturn: (data) => api.post('/purchase/returns/', data),
  getExpenses: (query) => api.get('/purchase/expenses/', { query }),
  createExpense: (data) => api.post('/purchase/expenses/', data),
  getVendorLedger: (vendorId) => api.get(`/purchase/vendors/${vendorId}/ledger/`),
  getBillOutstanding: (billId) => api.get(`/purchase/bills/${billId}/outstanding/`),
  cancelPurchaseBill: (id, reason) => api.post(`/purchase/bills/${id}/cancel/`, { reason }),
  cancelPurchaseReturn: (id, reason) => api.post(`/purchase/returns/${id}/cancel/`, { reason }),
  cancelPurchaseOrder: (id, reason) => api.post(`/purchase/orders/${id}/cancel/`, { reason }),
};

// ── Parties ──────────────────────────────────────────────────────────────

export const partiesService = {
  getParties: (query) => api.get('/parties/', { query }),
  getParty: (id) => api.get(`/parties/${id}/`),
  createParty: (data) => api.post('/parties/', data),
  updateParty: (id, data) => api.patch(`/parties/${id}/`, data),
  getCustomers: (query) => api.get('/parties/customers/', { query }),
  getVendors: (query) => api.get('/parties/vendors/', { query }),
  getSummary: (id) => api.get(`/parties/${id}/summary/`),
  getDocuments: (id, query) => api.get(`/parties/${id}/documents/`, { query }),
  recordFunds: (id, data) => api.post(`/parties/${id}/record-funds/`, data),
  setPortalLogin: (id, data) => api.post(`/parties/${id}/portal-login/`, data),
};

// ── HRMS ─────────────────────────────────────────────────────────────────

export const hrmsService = {
  // Existing — preserved
  getEmployees: (query) => api.get('/hrms/employees/', { query }),
  getLeaveRequests: (query) => api.get('/hrms/leave/', { query }),
  getPayroll: (query) => api.get('/hrms/payroll/', { query }),
  // Attendance & regularization
  getAttendance: (query) => api.get('/hrms/attendance/', { query }),
  getRegularizations: (query) => api.get('/hrms/attendance/regularizations/', { query }),
  markAttendance: (data) => api.post('/hrms/attendance/', data),
  bulkMarkAttendance: (data) => api.post('/hrms/attendance/bulk/', data),
  requestRegularization: (data) => api.post('/hrms/attendance/regularizations/', data),
  approveRegularization: (id, approved) => api.patch(`/hrms/attendance/regularizations/${id}/`, { approved }),
  // Leave & payroll
  requestLeave: (data) => api.post('/hrms/leave/', data),
  approveLeave: (id, approved) => api.patch(`/hrms/leave/${id}/`, { approved }),
  processPayroll: (data) => api.post('/hrms/payroll/process/', data),
  // Asset requests & categories
  getAssetRequests: (query) => api.get('/hrms/asset-requests/', { query }),
  requestAsset: (data) => api.post('/hrms/asset-requests/', data),
  getAssetCategories: () => api.get('/hrms/asset-categories/'),
  // Recruitment pipeline
  createJob: (data) => api.post('/hrms/jobs/', data),
  moveCandidate: (id, stage) => api.patch(`/hrms/candidates/${id}/`, { stage }),
  scheduleInterview: (data) => api.post('/hrms/interviews/', data),
  createOffer: (data) => api.post('/hrms/offers/', data),
  // Performance / training / org
  getKpis: (query) => api.get('/hrms/performance/kpis/', { query }),
  getAppraisals: (query) => api.get('/hrms/performance/appraisals/', { query }),
  getCycles: (query) => api.get('/hrms/performance/cycles/', { query }),
  getIndicators: (query) => api.get('/hrms/performance/indicators/', { query }),
  getGoals: (query) => api.get('/hrms/performance/goals/', { query }),
  createAppraisal: (data) => api.post('/hrms/performance/appraisals/', data),
  trackGoal: (id, data) => api.patch(`/hrms/performance/goals/${id}/`, data),
  getTrainings: (query) => api.get('/hrms/trainings/', { query }),
  // Recruitment public getters
  getJobs: (query) => api.get('/hrms/jobs/', { query }),
  getCandidates: (query) => api.get('/hrms/candidates/', { query }),
  getInterviews: (query) => api.get('/hrms/interviews/', { query }),
  getOffers: (query) => api.get('/hrms/offers/', { query }),
  getApplications: (query) => api.get('/hrms/applications/', { query }),
  getOnboarding: (query) => api.get('/hrms/onboarding/', { query }),
};

// ── Inventory ────────────────────────────────────────────────────────────

export const inventoryService = {
  // Existing — preserved
  getItems: (query) => api.get('/inventory/items/', { query }),
  getStockPositions: (query) => api.get('/inventory/stock/', { query }),
  getTransfers: (query) => api.get('/inventory/transfers/', { query }),
  getLocations: (query) => api.get('/inventory/locations/', { query }),
  // Master, movements, valuation & audit
  createItem: (data) => api.post('/inventory/items/', data),
  updateItem: (id, data) => api.patch(`/inventory/items/${id}/`, data),
  // Item Types
  getItemTypes: (query) => api.get('/inventory/item-types/', { query }),
  createItemType: (data) => api.post('/inventory/item-types/', data),
  updateItemType: (id, data) => api.patch(`/inventory/item-types/${id}/`, data),
  deleteItemType: (id) => api.delete(`/inventory/item-types/${id}/`),
  activateItemType: (id) => api.post(`/inventory/item-types/${id}/activate/`),
  deactivateItemType: (id) => api.post(`/inventory/item-types/${id}/deactivate/`),
  // Categories
  getCategories: (query) => api.get('/inventory/categories/', { query }),
  createCategory: (data) => api.post('/inventory/categories/', data),
  updateCategory: (id, data) => api.patch(`/inventory/categories/${id}/`, data),
  deleteCategory: (id) => api.delete(`/inventory/categories/${id}/`),
  activateCategory: (id) => api.post(`/inventory/categories/${id}/activate/`),
  deactivateCategory: (id) => api.post(`/inventory/categories/${id}/deactivate/`),
  // Material Grades
  getMaterialGrades: (query) => api.get('/inventory/material-grades/', { query }),
  createMaterialGrade: (data) => api.post('/inventory/material-grades/', data),
  updateMaterialGrade: (id, data) => api.patch(`/inventory/material-grades/${id}/`, data),
  deleteMaterialGrade: (id) => api.delete(`/inventory/material-grades/${id}/`),
  activateMaterialGrade: (id) => api.post(`/inventory/material-grades/${id}/activate/`),
  deactivateMaterialGrade: (id) => api.post(`/inventory/material-grades/${id}/deactivate/`),
  // Stock adjustments and movements
  adjustStock: (data) => api.post('/inventory/adjustments/', data),
  getMovements: (query) => api.get('/inventory/movements/', { query }),
  createTransfer: (data) => api.post('/inventory/transfers/', data),
  receiveTransfer: (id, data) => api.post(`/inventory/transfers/${id}/receive/`, data || {}),
  cancelTransfer: (id) => api.post(`/inventory/transfers/${id}/cancel/`),
  dispatchTransfer: (id) => api.post(`/inventory/transfers/${id}/dispatch/`),
  updateTransferStatus: (id, status) => api.patch(`/inventory/transfers/${id}/`, { status }),
  // reportFaultyPart: (data) => api.post('/inventory/faulty-parts/', data),
  // updateFaultyPartStatus: (id, status) => api.patch(`/inventory/faulty-parts/${id}/`, { status }),  // Hidden: Faulty Parts out of scope
  // recordServiceUsage: (data) => api.post('/inventory/service-usage/', data),
  // getValuation: (query) => api.get('/inventory/valuation/', { query }),
  // createZoneRequest: (data) => api.post('/inventory/zone-requests/', data),
  // updateZoneRequest: (id, status) => api.patch(`/inventory/zone-requests/${id}/`, { status }),  // Hidden: Service Usage / Valuation / Zone Requests out of scope
  createMonthEndAudit: (data) => api.post('/inventory/audits/', data),
};

// ── Accounts ─────────────────────────────────────────────────────────────

export const accountsService = {
  getJournalEntries: (query) => api.get('/accounts/journal/', { query }),
  createJournalEntry: (data) => api.post('/accounts/journal/', data),
  getLedger: (accountId, query) => api.get(`/accounts/ledger/${accountId}/`, { query }),
  getProfitAndLoss: (query) => api.get('/accounts/reports/profit-and-loss/', { query }),
  getBalanceSheet: (query) => api.get('/accounts/reports/balance-sheet/', { query }),
  getBankAccounts: () => api.get('/accounts/bank-accounts/'),
};

// ── Lead Source Integrations ──────────────────────────────────────────

export const integrationService = {
  // Public catalogue of all available integrations (grouped by category)
  getIntegrationCatalogue: () => api.get('/crm/integrations/catalog/'),
  // Tenant's connected integrations
  getTenantIntegrations: () => api.get('/crm/integrations/'),
  connectIntegration: (data) => api.post('/crm/integrations/', data),
  getIntegration: (id) => api.get(`/crm/integrations/${id}/`),
  updateIntegration: (id, data) => api.patch(`/crm/integrations/${id}/`, data),
  syncIntegration: (id, data = {}) => api.post(`/crm/integrations/${id}/sync/`, data),
  deleteIntegration: (id) => api.delete(`/crm/integrations/${id}/`),
  // Meta Conversions API (CAPI) event log, test & retry
  getCapiEvents: () => api.get('/crm/integrations/capi/events/'),
  sendCapiTestEvent: (data = {}) => api.post('/crm/integrations/capi/events/', { action: 'test', ...data }),
  retryCapiEvents: () => api.post('/crm/integrations/capi/events/', { action: 'retry' }),
};
