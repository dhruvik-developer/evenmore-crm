"""URL routes for live employee chat."""
from django.urls import path

from . import views

urlpatterns = [
    path("employees/", views.ChatEmployeesView.as_view(), name="chat-employees"),
    path("rooms/", views.ChatRoomListCreateView.as_view(), name="chat-rooms"),
    path("rooms/<uuid:pk>/", views.ChatRoomDetailView.as_view(), name="chat-room-detail"),
    path("rooms/<uuid:pk>/members/", views.ChatRoomMembersView.as_view(), name="chat-room-members"),
    path(
        "rooms/<uuid:pk>/members/<uuid:user_id>/",
        views.ChatRoomMemberRemoveView.as_view(),
        name="chat-room-member-remove",
    ),
    path(
        "rooms/<uuid:pk>/messages/",
        views.ChatMessageListCreateView.as_view(),
        name="chat-messages",
    ),
    path(
        "rooms/<uuid:pk>/messages/<uuid:msg_id>/",
        views.ChatMessageDeleteView.as_view(),
        name="chat-message-delete",
    ),
    path("rooms/<uuid:pk>/read/", views.ChatRoomReadView.as_view(), name="chat-room-read"),
]
