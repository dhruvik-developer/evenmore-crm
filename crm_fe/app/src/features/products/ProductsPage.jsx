import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Boxes,
  CheckCircle2,
  Edit2,
  FolderKanban,
  Layers,
  Plus,
  Search,
  Tag,
  Trash2,
  XCircle,
} from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import { Modal } from '../../components/ui/Modal';
import { Button } from '../../components/ui/Button';
import { Pagination } from '../../components/ui/Pagination';
import { useAsyncConfirm } from '../../components/ui/useAsyncConfirm';
import { inventoryService } from '../../services/domainServices';
import { useAppStore } from '../../stores/appStore';
import { canUse } from '../../utils/navAccess';

const listOf = (res) => (Array.isArray(res) ? res : res?.results || res?.data || []);

export function ProductsPage() {
  const { confirm: confirmDialog, dialog: confirmDialogEl } = useAsyncConfirm();
  const showToast = useAppStore((s) => s.showToast || s.setToast);
  const currentUser = useAppStore((s) => s.currentUser);
  const grantedPermissions = useAppStore((s) => s.permissions) || [];
  const canManageProducts = Boolean(
    currentUser?.isSuperuser || canUse(['manage_items', 'manage_masters'], grantedPermissions)
  );

  const [activeTab, setActiveTab] = useState('products'); // 'products' | 'categories'
  const [categories, setCategories] = useState([]);
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [selectedCategoryId, setSelectedCategoryId] = useState('ALL');
  const [search, setSearch] = useState('');

  // Pagination
  const [productPage, setProductPage] = useState(1);
  const [productPageSize, setProductPageSize] = useState(10);
  const [categoryPage, setCategoryPage] = useState(1);
  const [categoryPageSize, setCategoryPageSize] = useState(10);

  // Category modal state
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCat, setEditingCat] = useState(null);
  const [catForm, setCatForm] = useState({ name: '', description: '' });
  const [catSaving, setCatSaving] = useState(false);

  // Product modal state
  const [prodModalOpen, setProdModalOpen] = useState(false);
  const [editingProd, setEditingProd] = useState(null);
  const [prodForm, setProdForm] = useState({
    categoryId: '',
    name: '',
    sku: '',
    sellingPrice: '',
    description: '',
  });
  const [prodSaving, setProdSaving] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [catRes, itemRes] = await Promise.all([
        inventoryService.getCategories({ page_size: 500 }),
        inventoryService.getItems({ page_size: 500 }),
      ]);
      setCategories(listOf(catRes));
      setProducts(listOf(itemRes));
    } catch (err) {
      showToast?.(err?.message || 'Failed to load products and categories', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const categoryMap = useMemo(() => {
    const map = new Map();
    categories.forEach((c) => map.set(String(c.id), c));
    return map;
  }, [categories]);

  const productCountByCategory = useMemo(() => {
    const counts = new Map();
    products.forEach((p) => {
      const cid = String(p.categoryId || p.category_id || '');
      if (cid) counts.set(cid, (counts.get(cid) || 0) + 1);
    });
    return counts;
  }, [products]);

  const filteredCategories = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (c) =>
        String(c.name || '').toLowerCase().includes(q) ||
        String(c.description || '').toLowerCase().includes(q)
    );
  }, [categories, search]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      const cid = String(p.categoryId || p.category_id || '');
      if (selectedCategoryId !== 'ALL' && cid !== String(selectedCategoryId)) {
        return false;
      }
      if (!q) return true;
      const catName = categoryMap.get(cid)?.name || p.category || '';
      return (
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.sku || '').toLowerCase().includes(q) ||
        String(catName).toLowerCase().includes(q)
      );
    });
  }, [products, selectedCategoryId, search, categoryMap]);

  // Only active categories may be picked for a product (an inactive one stays
  // visible in the Categories tab, but never as a new choice).
  const activeCategories = useMemo(
    () => categories.filter((c) => (c.isActive ?? c.is_active ?? true) !== false),
    [categories]
  );
  const activeCategoryIds = useMemo(
    () => new Set(activeCategories.map((c) => String(c.id))),
    [activeCategories]
  );

  const categoryTotalPages = Math.max(1, Math.ceil(filteredCategories.length / categoryPageSize));
  const pagedCategories = useMemo(() => {
    const start = (categoryPage - 1) * categoryPageSize;
    return filteredCategories.slice(start, start + categoryPageSize);
  }, [filteredCategories, categoryPage, categoryPageSize]);

  // A new search starts both lists from their first page.
  useEffect(() => {
    setCategoryPage(1);
    setProductPage(1);
  }, [search]);

  // Deleting / filtering can leave the current category page past the end.
  useEffect(() => {
    if (categoryPage > categoryTotalPages) setCategoryPage(categoryTotalPages);
  }, [categoryPage, categoryTotalPages]);

  const pagedProducts = useMemo(() => {
    const start = (productPage - 1) * productPageSize;
    return filteredProducts.slice(start, start + productPageSize);
  }, [filteredProducts, productPage, productPageSize]);

  // ── Category CRUD ─────────────────────────────────────────────
  const openNewCategory = () => {
    setEditingCat(null);
    setCatForm({ name: '', description: '' });
    setCatModalOpen(true);
  };

  const openEditCategory = (cat) => {
    setEditingCat(cat);
    setCatForm({ name: cat.name || '', description: cat.description || '' });
    setCatModalOpen(true);
  };

  const saveCategory = async (e) => {
    e.preventDefault();
    const name = catForm.name.trim();
    if (!name) {
      showToast?.('Category name is required', 'error');
      return;
    }
    setCatSaving(true);
    try {
      const payload = { name, description: catForm.description.trim() };
      if (editingCat) {
        await inventoryService.updateCategory(editingCat.id, payload);
        showToast?.('Category updated', 'success');
      } else {
        await inventoryService.createCategory(payload);
        showToast?.('Category created', 'success');
      }
      setCatModalOpen(false);
      await loadData();
    } catch (err) {
      showToast?.(err?.message || 'Failed to save category', 'error');
    } finally {
      setCatSaving(false);
    }
  };

  const toggleCategoryActive = async (cat) => {
    try {
      const active = cat.isActive ?? cat.is_active ?? true;
      if (active) {
        await inventoryService.deactivateCategory(cat.id);
        showToast?.('Category deactivated', 'success');
      } else {
        await inventoryService.activateCategory(cat.id);
        showToast?.('Category activated', 'success');
      }
      await loadData();
    } catch (err) {
      showToast?.(err?.message || 'Failed to update category status', 'error');
    }
  };

  const removeCategory = async (cat) => {
    const ok = await confirmDialog({
      title: 'Delete Category',
      message: `Delete category "${cat.name}"?`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await inventoryService.deleteCategory(cat.id);
      showToast?.('Category deleted', 'success');
      if (String(selectedCategoryId) === String(cat.id)) {
        setSelectedCategoryId('ALL');
      }
      await loadData();
    } catch (err) {
      showToast?.(err?.message || 'Cannot delete category (it may have linked products)', 'error');
    }
  };

  // ── Product CRUD ──────────────────────────────────────────────
  const openNewProduct = () => {
    setEditingProd(null);
    const defaultCat =
      selectedCategoryId !== 'ALL' && activeCategoryIds.has(String(selectedCategoryId))
        ? String(selectedCategoryId)
        : String(activeCategories[0]?.id || '');
    setProdForm({
      categoryId: defaultCat,
      name: '',
      sku: '',
      sellingPrice: '',
      description: '',
    });
    setProdModalOpen(true);
  };

  const openEditProduct = (prod) => {
    setEditingProd(prod);
    setProdForm({
      categoryId: String(prod.categoryId || prod.category_id || ''),
      name: prod.name || '',
      sku: prod.sku || '',
      sellingPrice: prod.sellingPrice ?? prod.selling_price ?? '',
      description: prod.description || '',
    });
    setProdModalOpen(true);
  };

  const saveProduct = async (e) => {
    e.preventDefault();
    const name = prodForm.name.trim();
    if (!prodForm.categoryId) {
      showToast?.('Please select a category', 'error');
      return;
    }
    // A new product can never be filed under an inactive category; an existing
    // product may keep the (since deactivated) category it already has.
    const keepsOwnCategory =
      editingProd &&
      String(editingProd.categoryId || editingProd.category_id || '') === String(prodForm.categoryId);
    if (!activeCategoryIds.has(String(prodForm.categoryId)) && !keepsOwnCategory) {
      showToast?.('Selected category is inactive. Please choose an active category.', 'error');
      return;
    }
    if (!name) {
      showToast?.('Product name is required', 'error');
      return;
    }
    setProdSaving(true);
    try {
      const sku =
        prodForm.sku.trim() ||
        `PRD-${Date.now().toString(36).toUpperCase()}`;
      const payload = {
        name,
        sku,
        categoryId: prodForm.categoryId,
        description: prodForm.description.trim(),
        itemKind: editingProd?.itemKind || editingProd?.item_kind || 'Finished Product',
        sellingPrice:
          prodForm.sellingPrice === '' ? 0 : Number(prodForm.sellingPrice),
      };
      if (editingProd) {
        await inventoryService.updateItem(editingProd.id, payload);
        showToast?.('Product updated', 'success');
      } else {
        await inventoryService.createItem(payload);
        showToast?.('Product created', 'success');
      }
      setProdModalOpen(false);
      await loadData();
    } catch (err) {
      showToast?.(err?.message || 'Failed to save product', 'error');
    } finally {
      setProdSaving(false);
    }
  };

  const isProductActive = (prod) => {
    const lifecycle = prod.lifecycleStatus ?? prod.lifecycle_status;
    if (lifecycle != null) return lifecycle === 'Active';
    return prod.isActive ?? prod.is_active ?? true;
  };

  const toggleProductActive = async (prod) => {
    try {
      const active = isProductActive(prod);
      await inventoryService.updateItem(prod.id, {
        lifecycleStatus: active ? 'Archived' : 'Active',
      });
      showToast?.(active ? 'Product deactivated' : 'Product activated', 'success');
      await loadData();
    } catch (err) {
      showToast?.(err?.message || 'Failed to update product status', 'error');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Product Inventory"
        subtitle="Manage product categories and products organized by category"
        icon={Boxes}
        actions={
          canManageProducts ? (
            <div className="flex items-center gap-2">
              <Button variant="secondary" onClick={openNewCategory}>
                <Tag size={15} />
                <span>Add Category</span>
              </Button>
              <Button onClick={openNewProduct}>
                <Plus size={15} />
                <span>Add Product</span>
              </Button>
            </div>
          ) : null
        }
      />

      {/* Tabs + Filters */}
      <div className="bg-card border border-border rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('products')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
              activeTab === 'products'
                ? 'bg-primary text-white shadow-xs'
                : 'bg-soft text-text-secondary hover:text-text'
            }`}
          >
            <Layers size={14} />
            <span>Products ({products.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('categories')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
              activeTab === 'categories'
                ? 'bg-primary text-white shadow-xs'
                : 'bg-soft text-text-secondary hover:text-text'
            }`}
          >
            <FolderKanban size={14} />
            <span>Categories ({categories.length})</span>
          </button>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 w-full sm:w-auto">
          {activeTab === 'products' && (
            <select
              value={selectedCategoryId}
              onChange={(e) => setSelectedCategoryId(e.target.value)}
              className="h-9 w-full sm:w-auto px-3 rounded-xl border border-border bg-bg text-xs font-semibold text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
              aria-label="Filter by category"
            >
              <option value="ALL">All Categories</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({productCountByCategory.get(String(c.id)) || 0})
                </option>
              ))}
            </select>
          )}

          <div className="relative w-full sm:w-auto">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                activeTab === 'products'
                  ? 'Search products...'
                  : 'Search categories...'
              }
              className="h-9 pl-8 pr-3 w-full sm:w-64 rounded-xl border border-border bg-bg text-xs text-text placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="bg-card border border-border rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-muted">Loading...</div>
        ) : activeTab === 'categories' ? (
          filteredCategories.length === 0 ? (
            <div className="p-8 text-center text-xs text-muted">
              No categories found. Click <strong>Add Category</strong> to create one.
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-soft/70 border-b border-border text-muted uppercase tracking-wider text-[11px]">
                  <tr>
                    <th className="py-3 px-4">Category</th>
                    <th className="py-3 px-4">Description</th>
                    <th className="py-3 px-4">Products</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {pagedCategories.map((cat) => {
                    const active = cat.isActive ?? cat.is_active ?? true;
                    const count = productCountByCategory.get(String(cat.id)) || 0;
                    return (
                      <tr key={cat.id} className="hover:bg-soft/40 transition-colors">
                        <td className="py-3 px-4 font-semibold text-text">{cat.name}</td>
                        <td className="py-3 px-4 text-muted">{cat.description || '—'}</td>
                        <td className="py-3 px-4">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedCategoryId(String(cat.id));
                              setActiveTab('products');
                            }}
                            className="text-primary font-semibold hover:underline cursor-pointer"
                          >
                            {count} {count === 1 ? 'product' : 'products'}
                          </button>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                              active
                                ? 'bg-emerald-500/10 text-emerald-600'
                                : 'bg-slate-500/10 text-muted'
                            }`}
                          >
                            {active ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEditCategory(cat)}
                              className="p-1.5 rounded-lg text-muted hover:text-text hover:bg-soft cursor-pointer"
                              title="Edit category"
                            >
                              <Edit2 size={14} />
                            </button>
                            <button
                              type="button"
                              onClick={() => toggleCategoryActive(cat)}
                              className="p-1.5 rounded-lg text-muted hover:text-text hover:bg-soft cursor-pointer"
                              title={active ? 'Deactivate' : 'Activate'}
                            >
                              {active ? <XCircle size={14} /> : <CheckCircle2 size={14} />}
                            </button>
                            <button
                              type="button"
                              onClick={() => removeCategory(cat)}
                              className="p-1.5 rounded-lg text-muted hover:text-rose-600 hover:bg-rose-500/10 cursor-pointer"
                              title="Delete category"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
              <div className="border-t border-border bg-card px-3 py-2">
                <Pagination
                  total={filteredCategories.length}
                  page={categoryPage}
                  pageSize={categoryPageSize}
                  pageSizeOptions={[10, 20, 50, 100]}
                  onPageSizeChange={(newSize) => {
                    setCategoryPageSize(newSize);
                    setCategoryPage(1);
                  }}
                  onChange={setCategoryPage}
                />
              </div>
            </>
          )
        ) : filteredProducts.length === 0 ? (
          <div className="p-8 text-center text-xs text-muted">
            No products found. Click <strong>Add Product</strong> to create one.
          </div>
        ) : (
          <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-soft/70 border-b border-border text-muted uppercase tracking-wider text-[11px]">
                <tr>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4">Product</th>
                  <th className="py-3 px-4">SKU</th>
                  <th className="py-3 px-4">Price</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {pagedProducts.map((prod) => {
                  const active = isProductActive(prod);
                  const cid = String(prod.categoryId || prod.category_id || '');
                  const catName = categoryMap.get(cid)?.name || prod.category || 'Uncategorized';
                  const price = prod.sellingPrice ?? prod.selling_price ?? 0;
                  return (
                    <tr key={prod.id} className="hover:bg-soft/40 transition-colors">
                      <td className="py-3 px-4">
                        <span className="inline-block whitespace-nowrap px-2 py-0.5 rounded-lg bg-primary/10 text-primary font-semibold text-[11px]">
                          {catName}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-semibold text-text">{prod.name}</td>
                      <td className="py-3 px-4 font-mono text-muted">{prod.sku || '—'}</td>
                      <td className="py-3 px-4 font-semibold text-text">
                        {Number(price || 0).toLocaleString('en-IN')}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            active
                              ? 'bg-emerald-500/10 text-emerald-600'
                              : 'bg-slate-500/10 text-muted'
                          }`}
                        >
                          {active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditProduct(prod)}
                            className="p-1.5 rounded-lg text-muted hover:text-text hover:bg-soft cursor-pointer"
                            title="Edit product"
                          >
                            <Edit2 size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleProductActive(prod)}
                            className="p-1.5 rounded-lg text-muted hover:text-text hover:bg-soft cursor-pointer"
                            title={active ? 'Deactivate' : 'Activate'}
                          >
                            {active ? <XCircle size={14} /> : <CheckCircle2 size={14} />}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {filteredProducts.length > 0 && (
            <div className="border-t border-border bg-card px-3 py-2">
              <Pagination
                total={filteredProducts.length}
                page={productPage}
                pageSize={productPageSize}
                pageSizeOptions={[10, 20, 50, 100]}
                onPageSizeChange={(newSize) => {
                  setProductPageSize(newSize);
                  setProductPage(1);
                }}
                onChange={setProductPage}
              />
            </div>
          )}
          </>
        )}
      </div>

      {/* Category Modal */}
      <Modal
        isOpen={catModalOpen}
        onClose={() => setCatModalOpen(false)}
        title={editingCat ? 'Edit Category' : 'Add Category'}
      >
        <form onSubmit={saveCategory} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-text mb-1">
              Category Name <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              value={catForm.name}
              onChange={(e) => setCatForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="e.g. Machinery, Software, Services"
              className="w-full h-10 px-3 rounded-xl border border-border bg-bg text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-text mb-1">Description</label>
            <textarea
              rows={3}
              value={catForm.description}
              onChange={(e) => setCatForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="Optional description"
              className="w-full p-3 rounded-xl border border-border bg-bg text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCatModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={catSaving}>
              {catSaving ? 'Saving...' : editingCat ? 'Update Category' : 'Create Category'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Product Modal */}
      <Modal
        isOpen={prodModalOpen}
        onClose={() => setProdModalOpen(false)}
        title={editingProd ? 'Edit Product' : 'Add Product'}
      >
        <form onSubmit={saveProduct} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-text mb-1">
              Category <span className="text-rose-500">*</span>
            </label>
            <select
              value={prodForm.categoryId}
              onChange={(e) => setProdForm((f) => ({ ...f, categoryId: e.target.value }))}
              className="w-full h-10 px-3 rounded-xl border border-border bg-bg text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
              required
            >
              <option value="">Select Category</option>
              {activeCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              {/* Editing a product whose category was deactivated later: show it
                  (disabled) so the current value is visible, not silently blank. */}
              {editingProd && prodForm.categoryId && !activeCategoryIds.has(String(prodForm.categoryId)) && (
                <option value={prodForm.categoryId} disabled>
                  {categoryMap.get(String(prodForm.categoryId))?.name || 'Current category'} (Inactive)
                </option>
              )}
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold text-text mb-1">
              Product Name <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              value={prodForm.name}
              onChange={(e) => setProdForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="Enter product name"
              className="w-full h-10 px-3 rounded-xl border border-border bg-bg text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
              required
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-text mb-1">SKU (optional)</label>
              <input
                type="text"
                value={prodForm.sku}
                onChange={(e) => setProdForm((f) => ({ ...f, sku: e.target.value }))}
                placeholder="Auto-generated if blank"
                className="w-full h-10 px-3 rounded-xl border border-border bg-bg text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-text mb-1">Selling Price</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={prodForm.sellingPrice}
                onChange={(e) => setProdForm((f) => ({ ...f, sellingPrice: e.target.value }))}
                placeholder="0.00"
                className="w-full h-10 px-3 rounded-xl border border-border bg-bg text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-bold text-text mb-1">Description</label>
            <textarea
              rows={2}
              value={prodForm.description}
              onChange={(e) => setProdForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="Optional product description"
              className="w-full p-3 rounded-xl border border-border bg-bg text-xs text-text focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setProdModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={prodSaving}>
              {prodSaving ? 'Saving...' : editingProd ? 'Update Product' : 'Create Product'}
            </Button>
          </div>
        </form>
      </Modal>
      {confirmDialogEl}
    </div>
  );
}
export default ProductsPage;
