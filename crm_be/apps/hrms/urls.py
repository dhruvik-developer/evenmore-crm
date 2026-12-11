"""URL routing for HRMS endpoints (/api/v1/hrms/...)."""
from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import (
    AttendanceViewSet,
    LeaveBalanceAdjustView,
    LeaveBalanceView,
    LeaveRequestViewSet,
    LeaveTypeViewSet,
)

router = DefaultRouter()
router.register("attendance", AttendanceViewSet, basename="hrms-attendance")
router.register("leave/types", LeaveTypeViewSet, basename="hrms-leave-types")
router.register("leave", LeaveRequestViewSet, basename="hrms-leave")

urlpatterns = [
    path("leave/balances/adjust/", LeaveBalanceAdjustView.as_view(), name="hrms-leave-balance-adjust"),
    path("leave/balances/", LeaveBalanceView.as_view(), name="hrms-leave-balances"),
    path("", include(router.urls)),
]
