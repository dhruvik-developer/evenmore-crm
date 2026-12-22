import { api, buildQuery } from './api';
import { uploadFileToBackend } from './fileUploadService';

export const chatService = {
  async listEmployees({ department = '', search = '' } = {}) {
    const qs = buildQuery({ department, search });
    return api.get(`/chat/employees/${qs}`);
  },

  async listRooms() {
    return api.get('/chat/rooms/');
  },

  async createDirectRoom(recipientId) {
    return api.post('/chat/rooms/', { type: 'direct', recipientId });
  },

  async createGroupRoom({
    name,
    description = '',
    department = '',
    includeDepartmentMembers = false,
    memberIds = [],
  }) {
    return api.post('/chat/rooms/', {
      type: 'group',
      name,
      description,
      department,
      includeDepartmentMembers,
      memberIds,
    });
  },

  async getRoom(roomId) {
    return api.get(`/chat/rooms/${roomId}/`);
  },

  async updateGroup(roomId, payload) {
    return api.patch(`/chat/rooms/${roomId}/`, payload);
  },

  async addMembers(roomId, { memberIds = [], department = '' } = {}) {
    return api.post(`/chat/rooms/${roomId}/members/`, { memberIds, department });
  },

  async removeMember(roomId, userId) {
    return api.delete(`/chat/rooms/${roomId}/members/${userId}/`);
  },

  async listMessages(roomId, { limit = 80, before = '' } = {}) {
    const qs = buildQuery({ limit, before });
    return api.get(`/chat/rooms/${roomId}/messages/${qs}`);
  },

  async uploadAttachment(file) {
    return uploadFileToBackend(file, file?.name, 'chat_attachment');
  },

  async sendMessage(roomId, { body = '', replyToId = null, attachmentId = null }) {
    return api.post(`/chat/rooms/${roomId}/messages/`, {
      body,
      ...(replyToId ? { replyToId } : {}),
      ...(attachmentId ? { attachmentId } : {}),
    });
  },

  async deleteMessage(roomId, messageId) {
    return api.delete(`/chat/rooms/${roomId}/messages/${messageId}/`);
  },

  async markRead(roomId) {
    return api.post(`/chat/rooms/${roomId}/read/`, {});
  },
};

export default chatService;
