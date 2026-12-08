"""Product and Category master routes (mounted at /api/v1/inventory/ and /api/v1/masters/)."""
from rest_framework.routers import DefaultRouter

from .views import (
    ItemCategoryViewSet,
    ItemTypeViewSet,
    ItemViewSet,
    MaterialGradeViewSet,
    UnitViewSet,
)

router = DefaultRouter(trailing_slash=True)
router.register("item-types", ItemTypeViewSet, basename="inventory-item-types")
router.register("material-grades", MaterialGradeViewSet, basename="inventory-material-grades")
router.register("items", ItemViewSet, basename="inventory-items")
router.register("categories", ItemCategoryViewSet, basename="inventory-categories")
router.register("units", UnitViewSet, basename="inventory-units")

urlpatterns = router.urls
