import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { Plus, Trash2, Package, ShoppingCart, Boxes, AlertTriangle, Search, X, Layers, ChevronDown, Scale, Truck } from 'lucide-react';
import { useERP } from '../../context/ERPContext';

const isActiveItem = (item) => item && item.isActive !== false && item.is_active !== false && item.status !== 'Inactive';
import { Button } from '../ui/Button';
import { SALES_LINE_KINDS, lineTotalWeight, formatKg, lineSpecText } from '../../utils/salesLineMetal';
import {
  METAL_MATERIALS, METAL_FORMS, METAL_FINISHES, materialOf, formOf, dimLabel, KIND_DEFAULT_FORM,
  kindUsesCalculator, suggestHsn, calcPieceWeight, pieceWeightOf, applySheetSpec, linePieces, sheetAutoDescription,
} from '../../utils/salesLineMetal';
import { sanitizeNumberInput, handleNumberInputFocus } from '../../utils/stringUtils';
import { LinePhotoControl, validateLinePhoto } from './LinePhotoControl';
import { uploadFileToBackend } from '../../services/fileUploadService';
import { tenantCurrencySymbol, formatTenantAmount } from '../../utils/currencyUtils';

const createEmptyLine = () => ({
  id: `li-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
  itemId: '',
  sku: '',
  itemSku: '',
  name: '',
  description: '',
  qty: 1,
  rate: '',
  discount: '',
  tax: 18,
  amount: 0,
  isUserModified: false,
  lineKind: 'Custom',
  isCustomManual: true,
  addToInventory: false,
  uom: 'Nos',
});

// Sheet-metal sales (allowCustomLines): a new line starts as a custom manual product or sheet metal
const createMetalLine = (kind = 'Sheet Metal', extra = {}) => {
  const base = { ...createEmptyLine(), lineKind: kind, isCustomManual: false, uom: kind === 'Service' ? 'Job' : 'Nos', ...extra };
  if (!kindUsesCalculator(kind)) return base;
  const spec = { material: 'MS', form: KIND_DEFAULT_FORM[kind] || 'Sheet', pieces: 1, basis: kind === 'Fabrication' ? 'pcs' : 'kg' };
  return { ...base, ...applySheetSpec(spec), qty: 1 };
};

const createCustomProductLine = (extra = {}) => ({
  ...createEmptyLine(),
  lineKind: 'Custom',
  isCustomManual: true,
  addToInventory: false,
  uom: 'Nos',
  tax: 18,
  ...extra,
});

// Processing / logistics charges added as service lines in one click.
const CHARGE_PRESETS = [
  'Cutting / shearing charges',
  'Laser / plasma cutting charges',
  'Bending / folding charges',
  'Rolling charges',
  'Polishing / finishing charges',
  'Transport charges',
  'Loading & unloading charges',
];

const MetalField = ({ label, children, className = '' }) => (
  <label className={`flex flex-col gap-0.5 text-[11px] font-semibold text-muted uppercase tracking-wide ${className}`}>
    {label}
    {children}
  </label>
);
const metalInput = 'text-[11px] font-normal normal-case tracking-normal px-2 py-1 rounded-md border border-border/70 bg-card text-text placeholder:text-muted focus:outline-none focus:border-primary transition';

// `allowCustomLines` (quotation-first sales): a line may be an inventory item
// or a service / fabrication / custom / free-text line with no item at all.
// It adds the unit field and names item-less lines as such; screens that do
// not pass it render exactly as before.
// Metal-industry sales (Sweven: machines, spare parts, MS table fabrication).
// The helpers live in utils/salesLineMetal.js so print views that must not
// load the ERP context (the public quotation page) can use them too.
const KIND_FROM_ITEM = { Machine: 'Machine', Part: 'Spare Part', Service: 'Service' };
// The earlier compact metal row (kind / material / spec / weight under the
// description) -- superseded by the calculator row, kept for rollback.
const USE_COMPACT_METAL_ROW = false;

// Stock picker: a category is a metal (Mild Steel, Aluminium…) linked to one
// item type (Sheet, Pipe, Rod…), so the same metal name repeats once per type.
const metalKey = (name) => String(name ?? '').trim().toLowerCase();
const categoryTypeLabel = (c, itemTypes) =>
  c.itemType || itemTypes.find((t) => t.id === c.itemTypeId)?.name || 'General';

const STAGE_KINDS = {
  raw_material: ['Raw Material', 'Consumable'],
  spare_part: ['Spare Part', 'Part', 'Component'],
  in_house_part: ['In-House Part'],
  final_product: ['Finished Product', 'Machine', 'Standalone'],
};

// `allowLinePhotos` (quotations): each top-level line can carry a photo of how
// the customised product will look -- uploaded straight away, sent as
// `imageFileId`, printed under the line on the quotation PDF.
export const LineItemEditor = ({ items = [], onChange, type = 'sales', readOnly = false, onRequestPO, allowCustomLines = false, integerQtyOnly = false, sourceLocationId = null, stageFilter = 'ALL', allowLinePhotos = false, enforceMoq = false, hideStock = false, itemsOverride = null }) => {
    const isTransfer = type === 'transfer';
    // Purchase orders: default a picked item to its MOQ (purchase unit) and
    // show measurement / MOQ per line. A lower qty is only warned about.
    const showMoq = type === 'purchase';
    const moqQty = (master, fallback = 1) => {
        const moq = Number(master?.moq) || 0;
        return enforceMoq && moq > 0 ? moq : fallback;
    };
    const {
      items: erpMasterItems = [],
      categories = [],
      itemTypes = [],
      categoryParts = [],
      itemParts = [],
      calculateItemStock,
      showToast,
    } = useERP();
    const masterItems = Array.isArray(itemsOverride) ? itemsOverride : erpMasterItems;

    // Line photos upload asynchronously: by the time one finishes the lines
    // may have changed, so the patch is applied to the latest list.
    const latestItemsRef = useRef(items);
    useEffect(() => { latestItemsRef.current = items; }, [items]);
    const [uploadingPhotoLineIds, setUploadingPhotoLineIds] = useState({});
    const patchLine = (lineId, index, patch) => {
      const current = latestItemsRef.current || [];
      const at = current[index]?.id === lineId ? index : current.findIndex((l) => l.id === lineId);
      if (at === -1) return;
      onChange(current.map((l, i) => (i === at ? { ...l, ...patch } : l)));
    };
    const handleLinePhotoSelect = async (index, file) => {
      const line = items[index];
      if (!line) return;
      const problem = validateLinePhoto(file);
      if (problem) {
        showToast?.(problem);
        return;
      }
      setUploadingPhotoLineIds((prev) => ({ ...prev, [line.id]: true }));
      try {
        const fileId = await uploadFileToBackend(file, file.name, 'product_image');
        const preview = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        // Offline / local mode keeps the preview only; nothing reaches a server.
        patchLine(line.id, index, { imageFileId: fileId || undefined, imageUrl: '', imagePreview: preview });
      } catch (err) {
        showToast?.(`Could not upload the photo: ${err?.message || 'storage error'}`);
      } finally {
        setUploadingPhotoLineIds((prev) => {
          const next = { ...prev };
          delete next[line.id];
          return next;
        });
      }
    };
    const handleLinePhotoRemove = (index) => {
      const line = items[index];
      if (!line) return;
      patchLine(line.id, index, { imageFileId: null, imageUrl: '', imagePreview: '' });
    };

    // Archived SKUs keep resolving for existing lines, but are never offered
    // in the pickers (#13).
    const pickableItems = useMemo(() => {
      const active = masterItems.filter(isActiveItem);
      if (stageFilter && stageFilter !== 'ALL' && STAGE_KINDS[stageFilter]) {
        return active.filter((it) => STAGE_KINDS[stageFilter].includes(it.itemKind));
      }
      return active;
    }, [masterItems, stageFilter]);

    const [isStockPickerOpen, setIsStockPickerOpen] = useState(false);
    const [stockPickerTargetMachineId, setStockPickerTargetMachineId] = useState(null);
    const [pickerSearch, setPickerSearch] = useState('');
    const [pickerTier, setPickerTier] = useState('ALL');
    const [pickerCategory, setPickerCategory] = useState('All');
    // Category id of the chosen metal + item type pair, or 'All' for every type of the metal.
    const [pickerTypeCategoryId, setPickerTypeCategoryId] = useState('All');
    const [collapsedMachines, setCollapsedMachines] = useState({});

    const toggleCollapse = (machineLineId) => {
      setCollapsedMachines((prev) => ({
        ...prev,
        [machineLineId]: !prev[machineLineId],
      }));
    };

    const openStockPicker = (targetMachineId = null) => {
      setStockPickerTargetMachineId(targetMachineId);
      setIsStockPickerOpen(true);
    };

    // Resolve all BOM parts for an item from itemParts, item.bomLines/bom, or categoryParts
    const resolveBomPartsForItem = (targetItem) => {
        if (!targetItem) return [];
        const machineBom = itemParts.filter(ip => ip.parentItemId === targetItem.id);
        if (machineBom.length > 0) return machineBom;

        if (Array.isArray(targetItem.bomLines) && targetItem.bomLines.length > 0) {
            return targetItem.bomLines.map(bl => ({
                partItemId: bl.partItemId || bl.itemId,
                requiredQty: Number(bl.requiredQty || bl.qty || 1),
            }));
        }
        if (Array.isArray(targetItem.bom) && targetItem.bom.length > 0) {
            return targetItem.bom.map(bl => ({
                partItemId: bl.partItemId || bl.itemId,
                requiredQty: Number(bl.requiredQty || bl.qty || 1),
            }));
        }

        const itemCategory = categories.find(
          (c) => c.id === targetItem.categoryId || c.name?.toLowerCase() === targetItem.category?.toLowerCase()
        );
        if (itemCategory) {
            const catParts = categoryParts.filter((cp) => cp.categoryId === itemCategory.id);
            if (catParts.length > 0) {
                return catParts.map((cp) => ({
                    partItemId: cp.itemId,
                    requiredQty: Number(cp.defaultQty || 1),
                }));
            }
        }
        return [];
    };

    // Find all machine lines currently in the document
    const activeMachines = useMemo(() => {
      return items.filter((it) => {
        if (it.isBomPart) return false;
        const mObj = masterItems.find((mi) => mi.id === it.itemId || mi.sku === it.sku);
        const hasBom = resolveBomPartsForItem(mObj || it).length > 0;
        return mObj?.itemKind === 'Machine' || mObj?.itemKind === 'Standalone' || hasBom || items.some((child) => child.parentLineId === it.id);
      });
    }, [items, masterItems, itemParts, categoryParts, categories]);

    // Custom-first mode starts every blank row as a custom manual product line
    const newLine = () => (allowCustomLines ? createCustomProductLine() : createEmptyLine());

    // Ensure there is at least one default empty line item for editable forms
    useEffect(() => {
      if (!readOnly && items.length === 0 && onChange) {
        onChange([newLine()]);
      }
    }, [items.length, readOnly, onChange, allowCustomLines]);

    // Create a new line item (empty by default or populated if selected from stock picker)
    const handleAddItem = (defaultItem = null) => {
        if (!defaultItem) {
            // Replaced: onChange([...items, createEmptyLine()]);
            onChange([...items, newLine()]);
            return;
        }

        const unitRate = isTransfer
            ? (defaultItem.costPrice ?? defaultItem.sellingPrice ?? 0)
            : (type === 'sales'
                ? (defaultItem.sellingPrice || 0)
                : (defaultItem.costPrice || 0));

        const lineId = `li-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
        const rateVal = unitRate > 0 ? unitRate : '';
        const lineDiscount = 0;
        const lineTax = isTransfer ? 0 : 18;
        const startQty = moqQty(defaultItem, 1);
        const lineAmount = isTransfer
            ? Math.round(startQty * Number(rateVal || 0) * 100) / 100
            : Math.round(startQty * unitRate * 1.18 * 100) / 100;

        const newItem = {
            id: lineId,
            itemId: defaultItem.id || '',
            sku: defaultItem.sku || '',
            itemSku: defaultItem.sku || '',
            name: defaultItem.name || '',
            description: defaultItem.name || '',
            qty: startQty,
            ...(showMoq ? { moq: Number(defaultItem.moq) || 0, measureLabel: defaultItem.measureLabel || '' } : {}),
            rate: rateVal,
            discount: lineDiscount,
            tax: lineTax,
            amount: lineAmount,
            isUserModified: false,
            // [PHASE-2A] propagate weight-item config (steel by kg) onto the transaction line
            isWeightItem: Boolean(defaultItem.isWeightItem),
            theoreticalWeight: Number(defaultItem.theoreticalWeight) || 0,
            tolerancePct: defaultItem.tolerancePct !== undefined ? Number(defaultItem.tolerancePct) : 2,
            weightUnit: defaultItem.weightUnit || 'kg',
            // [PHASE-2E.1] propagate HSN/SAC codes for GST invoice printing
            hsnCode: defaultItem.hsnCode || defaultItem.hsnSac || '',
            sacCode: defaultItem.sacCode || '',
        };

        // Expand BOM / components needed to make this item
        const bomPartsToExpand = resolveBomPartsForItem(defaultItem);
        if (bomPartsToExpand.length > 0) {
            const childLines = bomPartsToExpand.map((bp) => {
                const childItem = masterItems.find((mi) => mi.id === bp.partItemId);
                const childRate = childItem
                  ? (type === 'sales' ? (childItem.sellingPrice || 0) : (childItem.costPrice || 0))
                  : 0;
                const childQty = (bp.requiredQty || 1) * 1;
                const childGross = childQty * childRate;
                const childAmount = Math.round(childGross * 1.18 * 100) / 100;

                return {
                    id: `li-bom-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
                    itemId: childItem ? childItem.id : bp.partItemId,
                    sku: childItem ? childItem.sku : '',
                    itemSku: childItem ? childItem.sku : '',
                    name: childItem ? childItem.name : `Component for ${defaultItem.name}`,
                    description: childItem
                      ? `${childItem.name} (BOM Part for ${defaultItem.sku})`
                      : `BOM Part for ${defaultItem.sku}`,
                    qty: childQty,
                    rate: childRate,
                    discount: 0,
                    tax: 18,
                    amount: childAmount,
                    isBomGenerated: true,
                    isBomPart: true,
                    isUserModified: false,
                    parentLineId: lineId,
                    bomSourceItemId: defaultItem.id,
                    parentSku: defaultItem.sku,
                };
            });
            onChange([...items, newItem, ...childLines]);
        } else {
            onChange([...items, newItem]);
        }
    };

    // Handler to add a stock item either as a Top-Level line or as a Sub-Component to a Machine
    const handleAddStockItem = (defaultItem, targetMachineId = null) => {
        if (!defaultItem) return;

        const unitRate = type === 'sales'
            ? (defaultItem.sellingPrice || 0)
            : (defaultItem.costPrice || 0);

        if (targetMachineId) {
            const parentIndex = items.findIndex((it) => it.id === targetMachineId);
            const parentMachine = items[parentIndex];
            if (parentIndex === -1 || !parentMachine) {
                handleAddItem(defaultItem);
                return;
            }

            const childLine = {
                id: `li-bom-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
                itemId: defaultItem.id,
                sku: defaultItem.sku || '',
                itemSku: defaultItem.sku || '',
                name: defaultItem.name,
                description: `${defaultItem.name} (Custom Part for ${parentMachine.name || parentMachine.sku})`,
                qty: 1,
                rate: unitRate,
                discount: 0,
                tax: 18,
                amount: Math.round(unitRate * 1.18 * 100) / 100,
                isBomGenerated: true,
                isBomPart: true,
                isUserModified: true,
                isCustomAddedPart: true,
                parentLineId: parentMachine.id,
                bomSourceItemId: parentMachine.itemId,
                parentSku: parentMachine.sku || parentMachine.itemSku,
            };

            // Find insertion position: after the last child of this parent machine
            let insertIndex = parentIndex + 1;
            while (insertIndex < items.length && items[insertIndex].parentLineId === parentMachine.id) {
                insertIndex++;
            }

            const newItems = [...items];
            newItems.splice(insertIndex, 0, childLine);

            if (collapsedMachines[parentMachine.id]) {
                setCollapsedMachines((prev) => ({ ...prev, [parentMachine.id]: false }));
            }

            onChange(newItems);
        } else {
            handleAddItem(defaultItem);
        }
    };

    const handleItemSelect = (index, itemId) => {
        const current = items[index] || {};

        if (!itemId) {
            // Cleared back to blank -> also remove any previous BOM children
            const filteredItems = items.filter((it, i) => i === index || it.parentLineId !== current.id);
            const currentPos = filteredItems.findIndex((it) => it.id === current.id || it === current);
            const updated = [...filteredItems];
            updated[currentPos >= 0 ? currentPos : index] = {
                // Replaced: ...createEmptyLine(),
                ...newLine(),
                id: current.id || `li-${Date.now()}`,
            };
            onChange(updated);
            return;
        }

        const selected = masterItems.find((i) => i.id === itemId);
        if (!selected) return;

        const unitRate = isTransfer
            ? (selected.costPrice ?? selected.sellingPrice ?? 0)
            : (type === 'sales' ? (selected.sellingPrice || 0) : (selected.costPrice || 0));
        const lineId = current.id || `li-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
        // A newly picked item on a PO starts at its MOQ.
        const qty = current.itemId !== selected.id ? moqQty(selected, current.qty || 1) : (current.qty || 1);
        const discount = isTransfer ? 0 : (current.discount || 0);
        const tax = isTransfer ? 0 : (current.tax ?? 18);
        const rateVal = unitRate > 0 ? unitRate : (current.rate || '');
        const gross = qty * Number(rateVal || 0);
        const afterDisc = isTransfer ? gross : gross * (1 - discount / 100);
        const amount = isTransfer ? Math.round(gross * 100) / 100 : Math.round(afterDisc * (1 + tax / 100) * 100) / 100;

        const updatedMain = {
            ...current,
            id: lineId,
            itemId: selected.id,
            sku: selected.sku,
            itemSku: selected.sku,
            name: selected.name,
            description: selected.name,
            qty,
            rate: rateVal,
            discount,
            tax,
            amount,
            isUserModified: false,
            ...(showMoq ? { moq: Number(selected.moq) || 0, measureLabel: selected.measureLabel || '' } : {}),
            // [PHASE-2A] propagate weight-item config (steel by kg) onto the transaction line
            isWeightItem: Boolean(selected.isWeightItem),
            theoreticalWeight: Number(selected.theoreticalWeight) || 0,
            tolerancePct: selected.tolerancePct !== undefined ? Number(selected.tolerancePct) : 2,
            weightUnit: selected.weightUnit || 'kg',
            // [PHASE-2E.1] propagate HSN/SAC codes for GST invoice printing
            hsnCode: selected.hsnCode || current.hsnCode || '',
            sacCode: selected.sacCode || current.sacCode || '',
            // Metal-industry sales: kind and weight per unit from the item master.
            // Replaced (sheet-metal sales): + calculator bound to the item's stock unit.
            // ...(allowCustomLines ? {
            //     lineKind: KIND_FROM_ITEM[selected.itemKind] || current.lineKind || '',
            //     unitWeight: Number(selected.theoreticalWeight) || current.unitWeight || '',
            // } : {}),
            ...(allowCustomLines ? (() => {
                const unit = selected.salesUnit || selected.uom || 'Nos';
                const kgItem = Boolean(selected.isWeightItem) || /^kgs?$/i.test(String(unit));
                const kind = KIND_FROM_ITEM[selected.itemKind] || (kgItem ? 'Sheet Metal' : (current.lineKind || 'Sheet Metal'));
                const theoretical = Number(selected.theoreticalWeight) || 0;
                return {
                    lineKind: kind,
                    uom: unit,
                    unitWeight: theoretical || current.unitWeight || '',
                    // Stock moves in the item's unit, so the basis is fixed by it.
                    sheetSpec: kindUsesCalculator(kind) ? {
                        ...(current.sheetSpec || {}),
                        basis: kgItem ? 'kg' : 'pcs',
                        weightPerPiece: theoretical || current.sheetSpec?.weightPerPiece || '',
                        weightManual: theoretical > 0,
                    } : null,
                };
            })() : {}),
        };

        // Expand BOM / components needed to make this item
        let bomPartsToExpand = resolveBomPartsForItem(selected);

        // Filter out existing children of this specific line if any
        const filteredItems = items.filter((it, i) => i === index || it.parentLineId !== current.id);
        const currentPos = filteredItems.findIndex((it) => it.id === current.id || it === current);

        if (bomPartsToExpand.length > 0) {
            // Build sub-part line items
            const childLineItems = bomPartsToExpand.map((bp) => {
                const childItem = masterItems.find((mi) => mi.id === bp.partItemId);
                const childRate = childItem
                  ? (type === 'sales' ? (childItem.sellingPrice || 0) : (childItem.costPrice || 0))
                  : 0;
                const childQty = (bp.requiredQty || 1) * qty;
                const childGross = childQty * childRate;
                const childAmount = Math.round(childGross * (1 + tax / 100) * 100) / 100;

                return {
                    id: `li-bom-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
                    itemId: childItem ? childItem.id : bp.partItemId,
                    sku: childItem ? childItem.sku : '',
                    itemSku: childItem ? childItem.sku : '',
                    name: childItem ? childItem.name : `Component for ${selected.name}`,
                    description: childItem
                      ? `${childItem.name} (BOM Part for ${selected.sku})`
                      : `BOM Part for ${selected.sku}`,
                    qty: childQty,
                    rate: childRate,
                    discount: 0,
                    tax: 18,
                    amount: childAmount,
                    isBomGenerated: true,
                    isBomPart: true,
                    isUserModified: false,
                    parentLineId: lineId,
                    bomSourceItemId: selected.id,
                    parentSku: selected.sku,
                };
            });

            const newItemsList = [...filteredItems];
            newItemsList[currentPos >= 0 ? currentPos : index] = updatedMain;
            // Insert child lines right after this item
            newItemsList.splice((currentPos >= 0 ? currentPos : index) + 1, 0, ...childLineItems);
            onChange(newItemsList);
        } else {
            const updated = [...filteredItems];
            updated[currentPos >= 0 ? currentPos : index] = updatedMain;
            onChange(updated);
        }
    };

    const handleFieldChange = (index, field, value) => {
        const updated = [...items];
        const current = { ...updated[index] };
        
        const prevQty = current.qty || 1;
        current[field] = value;

        // If user changed rate/discount/tax/qty directly on a BOM part, mark as user modified
        if (current.isBomGenerated && (field === 'qty' || field === 'rate' || field === 'discount' || field === 'tax')) {
            current.isUserModified = true;
        }

        const qty = Number(current.qty) || 0;
        const rate = Number(current.rate) || 0;
        const discount = isTransfer ? 0 : (Number(current.discount) || 0);
        const tax = isTransfer ? 0 : (Number(current.tax) || 0);
        const gross = Math.round(qty * rate * 100) / 100;
        const discAmt = isTransfer ? 0 : Math.round(gross * (discount / 100) * 100) / 100;
        const taxable = Math.max(0, Math.round((gross - discAmt) * 100) / 100);
        const lineTax = isTransfer ? 0 : Math.round(taxable * (tax / 100) * 100) / 100;
        const amount = isTransfer ? gross : Math.round((taxable + lineTax) * 100) / 100;
        current.amount = amount;
        updated[index] = current;

        // Rule: If machine quantity changed, scale untouched generated BOM lines
        if (field === 'qty' && qty > 0) {
            const parentLineId = current.id;
            // Find untouched children linked to this machine
            updated.forEach((line, lineIdx) => {
                if (line.parentLineId === parentLineId && !line.isUserModified) {
                    const baseItemPart = itemParts.find(
                      (ip) => ip.parentItemId === current.itemId && ip.partItemId === line.itemId
                    );
                    const ratio = baseItemPart?.requiredQty || (prevQty > 0 ? (line.qty / prevQty) : 1);
                    const newChildQty = Math.round(qty * ratio);

                    const cRate = Number(line.rate) || 0;
                    const cDisc = Number(line.discount) || 0;
                    const cTax = Number(line.tax) || 0;
                    const cGross = newChildQty * cRate;
                    const cAfterDisc = cGross * (1 - cDisc / 100);
                    const cAmount = Math.round(cAfterDisc * (1 + cTax / 100) * 100) / 100;

                    updated[lineIdx] = {
                        ...line,
                        qty: newChildQty,
                        amount: cAmount,
                    };
                }
            });
        }

        onChange(updated);
    };

    // ── sheet-metal calculator ────────────────────────────────────────────
    const withAmount = (line) => {
        const qty = Number(line.qty) || 0;
        const rate = Number(line.rate) || 0;
        const discount = Number(line.discount) || 0;
        const tax = Number(line.tax) || 0;
        const afterDisc = qty * rate * (1 - discount / 100);
        return { ...line, amount: Math.round(afterDisc * (1 + tax / 100) * 100) / 100 };
    };

    /** Change the calculator inputs; qty, unit, weight and spec text follow. */
    const handleSheetSpecChange = (index, patch) => {
        const current = items[index];
        if (!current) return;
        const spec = { ...(current.sheetSpec || {}), ...patch };
        const applied = applySheetSpec(spec);
        const master = current.itemId ? masterItems.find((mi) => mi.id === current.itemId) : null;
        if (master) applied.uom = master.salesUnit || master.uom || applied.uom;
        // A custom line names itself from the spec until the user types a name.
        const previousAuto = sheetAutoDescription(current.sheetSpec || {});
        const rename = !current.itemId && (!current.description || current.description === previousAuto);
        const updated = [...items];
        updated[index] = withAmount({
            ...current,
            ...applied,
            ...(rename ? { description: sheetAutoDescription(spec) } : {}),
        });
        onChange(updated);
    };

    const handleKindChange = (index, kind) => {
        const current = items[index];
        if (!current) return;
        if (!kindUsesCalculator(kind)) {
            const updated = [...items];
            updated[index] = { ...current, lineKind: kind, sheetSpec: null };
            onChange(updated);
            return;
        }
        const spec = current.sheetSpec || {
            material: 'MS', form: KIND_DEFAULT_FORM[kind] || 'Sheet', pieces: 1,
            basis: kind === 'Fabrication' ? 'pcs' : 'kg',
        };
        const updated = [...items];
        updated[index] = withAmount({ ...current, lineKind: kind, ...applySheetSpec(spec) });
        onChange(updated);
    };

    const [chargeModal, setChargeModal] = useState({
      isOpen: false,
      chargeName: '',
      payableValue: '',
      sacCode: '9965',
      tax: 18,
      notes: '',
    });

    const handleOpenChargeModal = (preset) => {
      if (!preset) return;
      const isTransport = preset.toLowerCase().includes('transport') || preset.toLowerCase().includes('loading');
      setChargeModal({
        isOpen: true,
        chargeName: preset,
        payableValue: '',
        sacCode: isTransport ? '9965' : '9988',
        tax: 18,
        notes: '',
      });
    };

    const handleConfirmAddCharge = () => {
      const rateVal = chargeModal.payableValue !== '' ? Number(chargeModal.payableValue) : '';
      const taxVal = chargeModal.tax !== '' ? Number(chargeModal.tax) : 18;
      const gross = (rateVal || 0) * 1;
      const amt = Math.round(gross * (1 + taxVal / 100) * 100) / 100;
      const newCharge = {
        ...createEmptyLine(),
        lineKind: 'Service',
        isCustomManual: false,
        name: chargeModal.chargeName,
        description: chargeModal.chargeName,
        specification: chargeModal.notes || '',
        uom: 'Job',
        qty: 1,
        rate: rateVal,
        tax: taxVal,
        discount: 0,
        amount: amt,
        hsnCode: chargeModal.sacCode || '',
        sacCode: chargeModal.sacCode || '',
      };
      onChange([...items, newCharge]);
      setChargeModal({ isOpen: false, chargeName: '', payableValue: '', sacCode: '9965', tax: 18, notes: '' });
    };

    const addChargeLine = (description, payable = '') => {
        if (!description) return;
        const rateVal = payable !== '' ? Number(payable) : '';
        const taxVal = 18;
        const gross = (rateVal || 0) * 1;
        const amt = Math.round(gross * (1 + taxVal / 100) * 100) / 100;
        const isTransport = description.toLowerCase().includes('transport') || description.toLowerCase().includes('loading');
        onChange([...items, {
            ...createEmptyLine(),
            lineKind: 'Service',
            isCustomManual: false,
            name: description,
            description,
            uom: 'Job',
            qty: 1,
            rate: rateVal,
            tax: taxVal,
            discount: 0,
            amount: amt,
            hsnCode: isTransport ? '9965' : '9988',
            sacCode: isTransport ? '9965' : '9988',
        }]);
    };

    const handleRemove = (index) => {
        const itemToRemove = items[index];
        if (!itemToRemove) return;

        let updated;
        // If removing a parent machine, remove BOTH the parent AND all its child BOM parts!
        if (itemToRemove.id) {
            updated = items.filter((it, i) => i !== index && it.parentLineId !== itemToRemove.id);
        } else {
            updated = items.filter((_, i) => i !== index);
        }

        if (updated.length === 0) {
            // Keep at least one ready-to-select line item
            // Replaced: onChange([createEmptyLine()]);
            onChange([newLine()]);
        } else {
            onChange(updated);
        }
    };

    const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
    const itemMetalKey = useCallback(
        (it) => metalKey(categoryById.get(it.categoryId)?.name ?? it.category),
        [categoryById]
    );
    // An item counts under a type when it sits in that exact category, or its
    // own item type matches (items keep an item type apart from their category).
    const itemHasType = useCallback((it, typeCategory) => {
        if (it.categoryId && it.categoryId === typeCategory.id) return true;
        if (it.itemTypeId && typeCategory.itemTypeId) return it.itemTypeId === typeCategory.itemTypeId;
        return metalKey(it.itemType) === metalKey(categoryTypeLabel(typeCategory, itemTypes));
    }, [itemTypes]);

    // Each metal listed once in the picker's category dropdown, with its item count.
    const pickerMetals = useMemo(() => {
        const byKey = new Map();
        categories.forEach((c) => {
            const key = metalKey(c.name);
            if (key && !byKey.has(key)) byKey.set(key, { name: String(c.name).trim(), count: 0 });
        });
        pickableItems.forEach((it) => {
            const metal = byKey.get(itemMetalKey(it));
            if (metal) metal.count += 1;
        });
        return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
    }, [categories, pickableItems, itemMetalKey]);

    // Item types (Sheet, Pipe, Rod…) available under the chosen metal, with item counts.
    const pickerMetalTypes = useMemo(() => {
        if (pickerCategory === 'All') return [];
        const metalItems = pickableItems.filter((it) => itemMetalKey(it) === metalKey(pickerCategory));
        return categories
            .filter((c) => metalKey(c.name) === metalKey(pickerCategory))
            .map((c) => ({
                id: c.id,
                label: categoryTypeLabel(c, itemTypes),
                count: metalItems.filter((it) => itemHasType(it, c)).length,
            }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }, [categories, itemTypes, pickableItems, pickerCategory, itemMetalKey, itemHasType]);

    const pickerTypeCategory = pickerTypeCategoryId !== 'All' ? categoryById.get(pickerTypeCategoryId) : null;

    const filteredStockPickerItems = useMemo(() => {
        return pickableItems.filter((it) => {
            if (pickerTier !== 'ALL' && STAGE_KINDS[pickerTier] && !STAGE_KINDS[pickerTier].includes(it.itemKind)) {
                return false;
            }
            if (pickerCategory !== 'All') {
                if (itemMetalKey(it) !== metalKey(pickerCategory)) return false;
                if (pickerTypeCategory && !itemHasType(it, pickerTypeCategory)) return false;
            }
            if (pickerSearch.trim()) {
                const q = pickerSearch.toLowerCase().trim();
                return String(it.name ?? '').toLowerCase().includes(q) || String(it.sku ?? '').toLowerCase().includes(q);
            }
            return true;
        });
    }, [pickableItems, pickerTier, pickerCategory, pickerTypeCategory, pickerSearch, itemMetalKey, itemHasType]);

    const displayItems = (!readOnly && items.length === 0) ? [createEmptyLine()] : items;

    const subtotal = displayItems.reduce((acc, it) => acc + ((Number(it.qty) || 0) * (Number(it.rate) || 0)), 0);
    const totalDiscount = displayItems.reduce((acc, it) => acc + ((Number(it.qty) || 0) * (Number(it.rate) || 0) * ((Number(it.discount) || 0) / 100)), 0);
    const totalTax = displayItems.reduce((acc, it) => {
        const grossAfterDisc = ((Number(it.qty) || 0) * (Number(it.rate) || 0)) * (1 - ((Number(it.discount) || 0) / 100));
        return acc + (grossAfterDisc * (((it.tax !== undefined ? Number(it.tax) : 18)) / 100));
    }, 0);
    const grandTotal = Math.round((subtotal - totalDiscount + totalTax) * 100) / 100;
    // Sheet-metal totals: what the truck carries.
    const totalWeightKg = allowCustomLines ? displayItems.reduce((acc, it) => acc + lineTotalWeight(it), 0) : 0;
    const totalPieces = allowCustomLines ? displayItems.reduce((acc, it) => acc + linePieces(it), 0) : 0;

    return (
    <div className="space-y-4 font-sans text-xs">
      {/* Scrolls sideways on narrow screens instead of clipping columns. */}
      <div className="border border-border rounded-xl bg-card shadow-xs overflow-x-auto custom-scrollbar">
        <table className="w-full min-w-[720px] lg:min-w-0 border-collapse text-xs">
          <thead>
            <tr className="bg-table-head border-b border-border text-[11px] font-bold text-text-secondary uppercase tracking-wider">
              <th className={`text-left px-3.5 py-3 ${hideStock ? 'w-[48%]' : 'w-[36%]'}`}>Item / Description</th>
              {!hideStock && <th className="text-center px-3 py-3 w-[12%]">Available Stock</th>}
              <th className="text-center px-3 py-3 w-[9%]">Qty</th>
              <th className="text-right px-3 py-3 w-[12%]">Unit Rate ({tenantCurrencySymbol()})</th>
              {!isTransfer && <th className="text-center px-3 py-3 w-[8%]">Disc (%)</th>}
              {!isTransfer && <th className="text-center px-3 py-3 w-[8%]">GST (%)</th>}
              <th className="text-right px-3.5 py-3 w-[11%]">Amount ({tenantCurrencySymbol()})</th>
              {!readOnly && <th className="w-10 px-2 py-3 text-center"></th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {displayItems.length === 0 && readOnly ? (
              <tr>
                <td colSpan={7} className="py-10 px-4 text-center">
                  <div className="max-w-sm mx-auto flex flex-col items-center">
                    <div className="w-12 h-12 rounded-2xl bg-primary-subtle text-primary flex items-center justify-center mb-3">
                      <Package className="w-6 h-6" />
                    </div>
                    <p className="text-sm font-bold text-text">No line items recorded</p>
                  </div>
                </td>
              </tr>
            ) : (
              displayItems.map((item, index) => {
                const masterObj = item.itemId
                  ? masterItems.find(mi => mi.id === item.itemId || mi.sku === item.sku)
                  : null;
                const isMachine = masterObj?.itemKind === 'Machine';
                const childPartsCount = item.id ? displayItems.filter(it => it.parentLineId === item.id).length : 0;
                const isParentCollapsed = item.parentLineId && collapsedMachines[item.parentLineId];

                // If this is a child component of a collapsed machine, hide row
                if (item.isBomPart && isParentCollapsed) {
                  return null;
                }

                const availableStock = masterObj
                  ? (sourceLocationId
                      ? (calculateItemStock(masterObj.id, sourceLocationId)?.available ?? masterObj.availableQty ?? 0)
                      : (masterObj.availableQty ?? masterObj.stock ?? 0))
                  : 0;
                // Service items hold no stock (server: STOCKLESS_ITEM_KINDS):
                // never a shortage or a "+PO" for them.
                const isStockless = masterObj?.itemKind === 'Service';
                const deficit = !hideStock && masterObj && !isStockless ? Math.max(0, (item.qty || 1) - availableStock) : 0;
                const isShortage = !hideStock && masterObj ? deficit > 0 : false;

                const nextItem = displayItems[index + 1];
                const isLastChildOfMachine = item.isBomPart && (!nextItem || nextItem.parentLineId !== item.parentLineId);
                const isStandaloneMachineWithoutChildren = isMachine && childPartsCount === 0 && !collapsedMachines[item.id];
                const targetMachineIdForSubAdd = item.parentLineId || item.id;

                return (
                  <React.Fragment key={item.id || index}>
                    <tr
                      className={`hover:bg-card-hover transition-colors ${
                        item.isBomPart
                          ? 'bg-purple-500/[0.04] dark:bg-purple-950/20'
                          : isMachine
                          ? 'bg-blue-500/[0.03] dark:bg-blue-950/20 font-medium'
                          : isShortage
                          ? 'bg-amber-500/5'
                          : ''
                      }`}
                    >
                      <td className="px-3.5 py-2.5 align-top">
                        {!readOnly ? (
                          item.isBomPart ? (
                            /* Indented Child Component Display */
                            <div className="pl-6 relative">
                              {/* Branch connector line */}
                              <div className="absolute left-1.5 top-0 bottom-4 w-3.5 border-l-2 border-b-2 border-purple-400/50 dark:border-purple-600/60 rounded-bl-lg pointer-events-none" />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span
                                    className="inline-flex items-center gap-1 text-[11px] font-bold text-purple-700 dark:text-purple-300 bg-purple-100 dark:bg-purple-900/40 border border-purple-300 dark:border-purple-700 px-2 py-0.5 rounded-full shrink-0"
                                    title={`Included part for ${item.parentSku || 'Machine'}`}
                                  >
                                    <Boxes size={10} /> Component
                                  </span>
                                  <span className="font-bold text-text text-xs">
                                    {item.name || item.description}
                                  </span>
                                  {item.itemSku && (
                                    <span className="font-mono text-[11px] text-muted">
                                      [{item.itemSku}]
                                    </span>
                                  )}
                                </div>
                                <input
                                  type="text"
                                  placeholder="Component serial / notes..."
                                  value={item.description || ''}
                                  onChange={(e) => handleFieldChange(index, 'description', e.target.value)}
                                  className="w-full text-[11px] px-2.5 py-1 mt-1.5 rounded-md border border-border/70 bg-card text-text placeholder:text-muted focus:outline-none focus:border-primary transition"
                                />
                              </div>
                            </div>
                          ) : (
                            /* Top-Level Item / Machine Selector */
                            <div>
                              {allowCustomLines && (item.isCustomManual ?? (!item.itemId && item.lineKind !== 'Service' && !kindUsesCalculator(item.lineKind))) ? (
                                <div className="space-y-1.5">
                                  <div className="flex items-center gap-1.5">
                                    <input
                                      type="text"
                                      placeholder="Product Name * (e.g. Custom MS Flange / Machine Table)"
                                      value={item.name || item.description || ''}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        handleFieldChange(index, 'name', val);
                                        handleFieldChange(index, 'description', val);
                                      }}
                                      className="w-full text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border bg-card text-text placeholder:text-muted focus:outline-none focus:border-primary transition"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleFieldChange(index, 'isCustomManual', false)}
                                      className="shrink-0 px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary-subtle border border-border rounded-lg transition flex items-center gap-1 cursor-pointer"
                                      title="Switch to select existing item from inventory"
                                    >
                                      <Boxes size={12} />
                                      <span>Select Item</span>
                                    </button>
                                  </div>
                                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <input
                                      type="text"
                                      placeholder="Specification / model / serial notes..."
                                      value={item.customNotes || (item.name && item.description !== item.name ? item.description : '')}
                                      onChange={(e) => handleFieldChange(index, 'customNotes', e.target.value)}
                                      className="flex-1 min-w-[140px] text-[11px] px-2 py-0.5 rounded-md border border-border/70 bg-card text-text placeholder:text-muted"
                                    />
                                    <label
                                      className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2 py-0.5 rounded border transition cursor-pointer select-none shrink-0 ${
                                        item.addToInventory
                                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
                                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                                      }`}
                                      title="When checked, this product will be automatically added to the inventory catalog when the estimate is created"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={Boolean(item.addToInventory)}
                                        onChange={(e) => handleFieldChange(index, 'addToInventory', e.target.checked)}
                                        className="rounded text-emerald-600 focus:ring-emerald-500 w-3.5 h-3.5 cursor-pointer"
                                      />
                                      <span>Add to Inventory</span>
                                      {item.addToInventory && (
                                        <span className="text-[11px] bg-emerald-600 text-white px-1 rounded font-bold">New</span>
                                      )}
                                    </label>
                                  </div>
                                </div>
                              ) : (
                                <div>
                                  <div className="flex items-center gap-2">
                                    <select
                                      value={item.itemId || ''}
                                      onChange={(e) => {
                                        if (e.target.value === '__custom_manual__') {
                                          handleFieldChange(index, 'isCustomManual', true);
                                          handleFieldChange(index, 'itemId', '');
                                          return;
                                        }
                                        handleItemSelect(index, e.target.value);
                                      }}
                                      className="w-full text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border bg-card text-text focus:outline-none focus:border-primary transition cursor-pointer"
                                    >
                                      {allowCustomLines && (
                                        <option value="__custom_manual__">✏️ Custom / New Product (Manual entry)</option>
                                      )}
                                      <option value="">{allowCustomLines ? '-- Service / custom line (no inventory item) --' : '-- Select Master Item --'}</option>
                                      {masterItems.filter((mi) => isActiveItem(mi) || mi.id === item.itemId).map((mi) => (
                                        <option key={mi.id} value={mi.id}>
                                          [{mi.sku}] {mi.name} {mi.itemKind === 'Machine' ? '(Machine & BOM)' : ''}
                                        </option>
                                      ))}
                                    </select>
                                    {allowCustomLines && (
                                      <button
                                        type="button"
                                        onClick={() => handleFieldChange(index, 'isCustomManual', true)}
                                        className="shrink-0 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:text-primary border border-border rounded-lg transition cursor-pointer"
                                        title="Switch back to manual custom product"
                                      >
                                        Manual
                                      </button>
                                    )}
                                    {/* [PHASE-2A] weight-based steel line indicator */}
                                    {item.isWeightItem && (
                                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-900/40 border border-blue-300 dark:border-blue-700 px-2 py-0.5 rounded-full shrink-0" title="Weighed at intake — stock & billing follow received kg">
                                        <Scale size={10} /> kg
                                      </span>
                                    )}
                                  </div>
                                  {isMachine && (
                                    <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                                      {childPartsCount > 0 && (
                                        <button
                                          type="button"
                                          onClick={() => toggleCollapse(item.id)}
                                          className="inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-bold rounded-md text-purple-700 dark:text-purple-300 bg-purple-100/80 dark:bg-purple-900/40 hover:bg-purple-200 dark:hover:bg-purple-900/60 border border-purple-300 dark:border-purple-700 transition cursor-pointer shadow-2xs"
                                        >
                                          <ChevronDown
                                            size={12}
                                            className={`transition-transform duration-200 ${collapsedMachines[item.id] ? '-rotate-90' : 'rotate-0'}`}
                                          />
                                          <Layers size={11} />
                                          <span>
                                            {collapsedMachines[item.id]
                                              ? `Show ${childPartsCount} Components`
                                              : `${childPartsCount} Components Included`}
                                          </span>
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => openStockPicker(item.id)}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold rounded-md text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-950/40 hover:bg-purple-100 dark:hover:bg-purple-900/60 border border-purple-300 dark:border-purple-700 transition cursor-pointer shadow-2xs"
                                        title={`Pick from stock to add component specifically to ${item.name || 'this machine'}`}
                                      >
                                        <Boxes size={10} />
                                        <span>+ Add Component</span>
                                      </button>
                                    </div>
                                  )}
                                  <input
                                    type="text"
                                    placeholder={allowCustomLines && !item.itemId ? 'Description * (e.g. Custom MS Fabrication Work)' : 'Custom line description / serial notes...'}
                                    value={item.description || ''}
                                    onChange={(e) => handleFieldChange(index, 'description', e.target.value)}
                                    className="w-full text-[11px] px-2.5 py-1 mt-1.5 rounded-md border border-border/70 bg-card text-text placeholder:text-muted focus:outline-none focus:border-primary transition"
                                  />
                                </div>
                              )}
                              {allowCustomLines && USE_COMPACT_METAL_ROW && (
                                /* Metal-industry detail: kind, material / grade, size / specification, weight per unit.
                                   Replaced by the sheet-metal calculator row below the line; kept switched off. */
                                <div className="grid grid-cols-2 sm:grid-cols-[110px_1fr_1.4fr_78px] gap-1.5 mt-1.5">
                                  <select
                                    aria-label="Line type"
                                    value={item.lineKind || ''}
                                    onChange={(e) => handleFieldChange(index, 'lineKind', e.target.value)}
                                    className="text-[11px] px-2 py-1 rounded-md border border-border/70 bg-card text-text focus:outline-none focus:border-primary transition cursor-pointer"
                                  >
                                    <option value="">Type…</option>
                                    {SALES_LINE_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                                  </select>
                                  <input
                                    type="text"
                                    aria-label="Material / grade"
                                    placeholder="Material / grade (MS IS 2062)"
                                    value={item.materialGrade || ''}
                                    onChange={(e) => handleFieldChange(index, 'materialGrade', e.target.value)}
                                    className="text-[11px] px-2 py-1 rounded-md border border-border/70 bg-card text-text placeholder:text-muted focus:outline-none focus:border-primary transition"
                                  />
                                  <input
                                    type="text"
                                    aria-label="Size / specification"
                                    placeholder="Size / section / thickness / finish"
                                    value={item.specification || ''}
                                    onChange={(e) => handleFieldChange(index, 'specification', e.target.value)}
                                    className="text-[11px] px-2 py-1 rounded-md border border-border/70 bg-card text-text placeholder:text-muted focus:outline-none focus:border-primary transition"
                                  />
                                  <input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    aria-label="Weight per unit (kg)"
                                    placeholder="Wt kg/unit"
                                    value={item.unitWeight ?? ''}
                                    onFocus={handleNumberInputFocus}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      if (raw === '') {
                                        handleFieldChange(index, 'unitWeight', '');
                                        return;
                                      }
                                      const cleaned = sanitizeNumberInput(raw);
                                      if (cleaned !== raw) e.target.value = cleaned;
                                      handleFieldChange(index, 'unitWeight', cleaned === '' ? '' : Math.max(0, Number(cleaned)));
                                    }}
                                    className="text-[11px] text-right px-2 py-1 rounded-md border border-border/70 bg-card text-text placeholder:text-muted focus:outline-none focus:border-primary transition"
                                  />
                                </div>
                              )}
                            </div>
                          )
                        ) : (
                          <div>
                            {item.isBomPart ? (
                              <div className="pl-5 relative flex items-center gap-1.5">
                                <div className="absolute left-1.5 top-0 bottom-2 w-2.5 border-l-2 border-b-2 border-purple-400/50 dark:border-purple-600/60 rounded-bl pointer-events-none" />
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-purple-600 dark:text-purple-300 bg-purple-500/10 px-1.5 py-0.5 rounded-full">
                                  <Boxes size={10} /> Component
                                </span>
                                <span className="font-semibold text-text">{item.name || item.description}</span>
                              </div>
                            ) : (
                              <div>
                                <p className="font-bold text-text flex items-center gap-1.5">{item.name || item.description || '—'}
                                  {/* [PHASE-2A] weight-based steel line indicator (read-only view) */}
                                  {item.isWeightItem && (
                                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-900/40 border border-blue-300 dark:border-blue-700 px-2 py-0.5 rounded-full shrink-0" title="Weight-based item — stock & billing follow received kg">
                                      <Scale size={10} /> kg
                                    </span>
                                  )}
                                </p>
                                {item.itemSku && (
                                  <span className="text-[11px] text-muted font-mono block mt-0.5">
                                    SKU: {item.itemSku}
                                  </span>
                                )}
                                {allowCustomLines && item.description && item.description !== (item.name || item.description) && (
                                  <span className="text-[11px] text-text-secondary block mt-0.5">{item.description}</span>
                                )}
                                {allowCustomLines && lineSpecText(item) && (
                                  <span className="text-[11px] text-muted block mt-0.5">{lineSpecText(item)}</span>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                        {allowLinePhotos && !item.isBomPart && (
                          <LinePhotoControl
                            line={item}
                            readOnly={readOnly}
                            uploading={Boolean(uploadingPhotoLineIds[item.id])}
                            onSelect={(file) => handleLinePhotoSelect(index, file)}
                            onRemove={() => handleLinePhotoRemove(index)}
                          />
                        )}
                      </td>

                      {!hideStock && (
                      <td className="px-3 py-2.5 text-center align-top">
                        <div className="flex flex-col items-center gap-1">
                          {!item.itemId || isStockless ? (
                            <span className="inline-block text-[11px] font-medium px-2 py-0.5 rounded-full border border-border text-muted bg-soft">
                              {isStockless || (allowCustomLines && (item.description || item.name)) ? 'Non-stock' : '—'}
                            </span>
                          ) : (
                            <>
                              <span
                                className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                                  availableStock <= 0
                                    ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-300 dark:border-rose-800'
                                    : isShortage
                                    ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-300 dark:border-amber-800'
                                    : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-300 dark:border-emerald-800'
                                }`}
                              >
                                {availableStock} Avail
                              </span>
                              {isShortage && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-600 dark:text-amber-400">
                                  <AlertTriangle size={10} /> Short: {deficit}
                                </span>
                              )}
                              {isShortage && onRequestPO && !readOnly && (
                                <button
                                  type="button"
                                  onClick={() => onRequestPO(item, deficit)}
                                  className="inline-flex items-center gap-1 mt-0.5 px-2 py-0.5 text-[11px] font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-md transition cursor-pointer shadow-2xs"
                                  title={`Shortage of ${deficit} units. Click to raise an Auto PO to supplier.`}
                                >
                                  <ShoppingCart size={10}/> +PO ({deficit})
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                      )}

                      <td className="px-3 py-2.5 text-center align-top">
                        {!readOnly ? (() => {
                          const unit = (masterObj?.salesUnit || masterObj?.uom || masterObj?.unit || 'Nos').toLowerCase();
                          const allowsDecimal = !integerQtyOnly && ['kg', 'mtr', 'meter', 'ltr', 'liter', 'ton'].includes(unit);
                          const qtyInput = (
                            <input
                              type="number"
                              min="1"
                              step={allowsDecimal ? "0.01" : "1"}
                              placeholder="1"
                              value={item.qty ?? ''}
                              onFocus={handleNumberInputFocus}
                              onKeyDown={(e) => {
                                if (integerQtyOnly && (e.key === '.' || e.key === '-' || e.key === '+' || e.key === 'e' || e.key === 'E')) {
                                  e.preventDefault();
                                }
                              }}
                              onChange={(e) => {
                                const raw = e.target.value;
                                if (raw === '') {
                                  handleFieldChange(index, 'qty', '');
                                  return;
                                }
                                if (integerQtyOnly) {
                                  const digitsOnly = raw.replace(/\D/g, '');
                                  const intVal = parseInt(digitsOnly, 10);
                                  if (!intVal || intVal <= 0) {
                                    handleFieldChange(index, 'qty', '');
                                  } else {
                                    handleFieldChange(index, 'qty', intVal);
                                  }
                                  return;
                                }
                                const cleaned = sanitizeNumberInput(raw);
                                if (cleaned !== raw) e.target.value = cleaned;
                                const val = parseFloat(cleaned);
                                if (isNaN(val) || val <= 0) {
                                  handleFieldChange(index, 'qty', '');
                                } else {
                                  handleFieldChange(index, 'qty', allowsDecimal ? val : Math.floor(val));
                                }
                              }}
                              onBlur={() => {
                                if (!item.qty || Number(item.qty) <= 0) {
                                  handleFieldChange(index, 'qty', allowsDecimal ? 0.01 : 1);
                                }
                              }}
                              className="w-16 text-center text-xs font-semibold px-2 py-1.5 rounded-lg border border-border bg-card text-text focus:outline-none focus:border-primary transition"
                            />
                          );
                          if (!allowCustomLines) return qtyInput;
                          // Unit: typed for a custom line, defaults to the item's own unit.
                          return (
                            <div className="flex flex-col items-center gap-1">
                              {qtyInput}
                              <input
                                type="text"
                                aria-label="Unit"
                                placeholder={masterObj?.salesUnit || masterObj?.uom || 'Unit'}
                                value={item.uom || ''}
                                onChange={(e) => handleFieldChange(index, 'uom', e.target.value)}
                                className="w-16 text-center text-[11px] px-2 py-1 rounded-md border border-border/70 bg-card text-text placeholder:text-muted focus:outline-none focus:border-primary transition"
                              />
                            </div>
                          );
                        })() : (
                          <span className="font-bold text-text">{item.qty}{allowCustomLines && item.uom ? ` ${item.uom}` : ''}</span>
                        )}
                        {showMoq && item.itemId && (() => {
                          const moqVal = Number(item.moq ?? masterObj?.moq) || 0;
                          const measure = item.measureLabel || masterObj?.measureLabel || '';
                          const unitLabel = masterObj?.purchaseUnit || item.uom || masterObj?.uom || '';
                          const below = moqVal > 0 && Number(item.qty || 0) < moqVal;
                          if (!moqVal && !measure && !unitLabel) return null;
                          return (
                            <span className="block mt-1 text-[10px] leading-tight text-muted">
                              {unitLabel && <span className="block">{unitLabel}{measure ? ` · ${measure}` : ''}</span>}
                              {!unitLabel && measure && <span className="block">{measure}</span>}
                              {moqVal > 0 && (
                                <span className={`block ${below ? 'font-bold text-amber-600 dark:text-amber-400' : ''}`} title={below ? 'Ordered quantity is below the minimum order quantity' : 'Minimum order quantity'}>
                                  {below && <AlertTriangle size={9} className="inline mr-0.5" />}MOQ {moqVal}{below ? ' · below MOQ' : ''}
                                </span>
                              )}
                            </span>
                          );
                        })()}
                      </td>

                      <td className="px-3 py-2.5 text-right align-top">
                        {!readOnly ? (
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            placeholder="0.00"
                            value={item.rate ?? ''}
                            onFocus={handleNumberInputFocus}
                            onChange={(e) => {
                              const raw = e.target.value;
                              if (raw === '') {
                                handleFieldChange(index, 'rate', '');
                                return;
                              }
                              const cleaned = sanitizeNumberInput(raw);
                              if (cleaned !== raw) e.target.value = cleaned;
                              handleFieldChange(index, 'rate', cleaned === '' ? '' : Math.max(0, Number(cleaned)));
                            }}
                            className="w-24 text-right font-mono text-xs font-semibold px-2 py-1.5 rounded-lg border border-border bg-card text-text focus:outline-none focus:border-primary transition ml-auto"
                          />
                        ) : (
                          <span className="font-mono font-semibold text-text">{formatTenantAmount(item.rate || 0, { minDecimals: 2, maxDecimals: 2, space: false })}</span>
                        )}
                        {allowCustomLines && item.uom && (
                          <span className="block text-[11px] text-muted mt-0.5">per {item.uom}</span>
                        )}
                      </td>

                      {!isTransfer && (
                        <td className="px-3 py-2.5 text-center align-top">
                          {!readOnly ? (
                            <input
                              type="number"
                              min="0"
                              max="100"
                              placeholder="0"
                              value={item.discount ?? ''}
                              onFocus={handleNumberInputFocus}
                              onChange={(e) => {
                                const raw = e.target.value;
                                if (raw === '') {
                                  handleFieldChange(index, 'discount', '');
                                  return;
                                }
                                const cleaned = sanitizeNumberInput(raw);
                                if (cleaned !== raw) e.target.value = cleaned;
                                const num = Number(cleaned);
                                handleFieldChange(index, 'discount', Math.min(100, Math.max(0, num)));
                              }}
                              className="w-14 text-center text-xs font-semibold px-2 py-1.5 rounded-lg border border-border bg-card text-text focus:outline-none focus:border-primary transition"
                            />
                          ) : (
                            <span className="text-text">{item.discount || 0}%</span>
                          )}
                        </td>
                      )}

                      {!isTransfer && (
                        <td className="px-3 py-2.5 text-center align-top">
                          {!readOnly ? (
                            <input
                              type="number"
                              min="0"
                              max="100"
                              placeholder="18"
                              value={item.tax ?? ''}
                              onFocus={handleNumberInputFocus}
                              onChange={(e) => {
                                const raw = e.target.value;
                                if (raw === '') {
                                  handleFieldChange(index, 'tax', '');
                                  return;
                                }
                                const cleaned = sanitizeNumberInput(raw);
                                if (cleaned !== raw) e.target.value = cleaned;
                                handleFieldChange(index, 'tax', Number(cleaned));
                              }}
                              className="w-14 text-center text-xs font-semibold px-2 py-1.5 rounded-lg border border-border bg-card text-text focus:outline-none focus:border-primary transition"
                            />
                          ) : (
                            <span className="text-text">{item.tax ?? 18}%</span>
                          )}
                        </td>
                      )}

                      <td className="px-3.5 py-2.5 text-right align-top font-mono font-bold text-text tabular-nums">
                        {formatTenantAmount(item.amount || 0, { minDecimals: 2, maxDecimals: 2, space: false })}
                      </td>

                      {!readOnly && (
                        <td className="px-2 py-2.5 text-center align-top">
                          <button
                            type="button"
                            onClick={() => handleRemove(index)}
                            className="p-1.5 text-muted hover:text-rose-600 hover:bg-rose-500/10 rounded-lg transition-colors cursor-pointer"
                            title={isMachine ? "Remove machine and all associated parts" : "Remove item"}
                          >
                            <Trash2 className="w-4 h-4"/>
                          </button>
                        </td>
                      )}
                    </tr>

                    {/* Sheet-metal calculator: material, form, size, pieces, weight, billing basis. */}
                    {allowCustomLines && !readOnly && !item.isBomPart && (() => {
                      const spec = item.sheetSpec || {};
                      const calc = kindUsesCalculator(item.lineKind || '') && item.sheetSpec;
                      const form = formOf(spec.form);
                      const auto = calcPieceWeight(spec);
                      const piece = pieceWeightOf(spec);
                      const lineKg = lineTotalWeight(item);
                      const basisLocked = Boolean(item.itemId);
                      const grades = materialOf(spec.material)?.grades || [];
                      return (
                        <tr className="bg-soft/30">
                          <td colSpan={8} className="px-3.5 pb-3 pt-0">
                            <div className="rounded-lg border border-border/70 bg-card-alt/60 p-2.5 space-y-2">
                              <div className="flex flex-wrap items-end gap-2">
                                <MetalField label="Type">
                                  <select value={item.lineKind || ''} onChange={(e) => handleKindChange(index, e.target.value)} className={`${metalInput} cursor-pointer`}>
                                    <option value="">—</option>
                                    {SALES_LINE_KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
                                  </select>
                                </MetalField>
                                {calc && (
                                  <>
                                    <MetalField label="Material">
                                      <select value={spec.material || ''} onChange={(e) => handleSheetSpecChange(index, { material: e.target.value })} className={`${metalInput} cursor-pointer`}>
                                        <option value="">—</option>
                                        {METAL_MATERIALS.map((m) => <option key={m.code} value={m.code}>{m.label}</option>)}
                                      </select>
                                    </MetalField>
                                    <MetalField label="Grade / make">
                                      {grades && grades.length > 0 ? (
                                        <select
                                          value={spec.grade || ''}
                                          onChange={(e) => handleSheetSpecChange(index, { grade: e.target.value })}
                                          className={`${metalInput} cursor-pointer min-w-[120px] bg-white`}
                                        >
                                          <option value="">— Select Grade —</option>
                                          {grades.map((g) => (
                                            <option key={g} value={g}>{g}</option>
                                          ))}
                                          {spec.grade && !grades.includes(spec.grade) && (
                                            <option value={spec.grade}>{spec.grade}</option>
                                          )}
                                        </select>
                                      ) : (
                                        <input
                                          type="text"
                                          value={spec.grade || ''}
                                          onChange={(e) => handleSheetSpecChange(index, { grade: e.target.value })}
                                          placeholder="Grade"
                                          className={`${metalInput} w-28 bg-white`}
                                        />
                                      )}
                                    </MetalField>
                                    <MetalField label="Form">
                                      <select value={spec.form || ''} onChange={(e) => handleSheetSpecChange(index, { form: e.target.value })} className={`${metalInput} cursor-pointer bg-white`}>
                                        {METAL_FORMS.map((f) => <option key={f.code} value={f.code}>{f.code}</option>)}
                                      </select>
                                    </MetalField>
                                    <MetalField label="Finish">
                                      <select
                                        value={spec.finish || ''}
                                        onChange={(e) => handleSheetSpecChange(index, { finish: e.target.value })}
                                        className={`${metalInput} cursor-pointer min-w-[120px] bg-white`}
                                      >
                                        <option value="">— Select Finish —</option>
                                        {METAL_FINISHES.map((f) => (
                                          <option key={f} value={f}>{f}</option>
                                        ))}
                                        {spec.finish && !METAL_FINISHES.includes(spec.finish) && (
                                          <option value={spec.finish}>{spec.finish}</option>
                                        )}
                                      </select>
                                    </MetalField>
                                  </>
                                )}
                                <MetalField label="HSN / SAC">
                                  <input
                                    value={item.hsnCode || item.sacCode || ''}
                                    onChange={(e) => {
                                      handleFieldChange(index, 'hsnCode', e.target.value);
                                      handleFieldChange(index, 'sacCode', e.target.value);
                                    }}
                                    placeholder={calc ? `e.g. ${suggestHsn(spec)}` : (item.lineKind === 'Service' ? '9965 / 9988' : 'HSN / SAC')}
                                    className={`${metalInput} w-24 font-mono`}
                                  />
                                </MetalField>
                                {!calc && (
                                  item.lineKind === 'Service' ? (
                                    <>
                                      <MetalField label={`Payable Charge Value (${tenantCurrencySymbol()}) *`} className="min-w-[150px]">
                                        <input
                                          type="number"
                                          min="0"
                                          step="0.01"
                                          placeholder="0.00"
                                          value={item.rate ?? ''}
                                          onFocus={handleNumberInputFocus}
                                          onChange={(e) => {
                                            const raw = e.target.value;
                                            if (raw === '') {
                                              handleFieldChange(index, 'rate', '');
                                              return;
                                            }
                                            const cleaned = sanitizeNumberInput(raw);
                                            if (cleaned !== raw) e.target.value = cleaned;
                                            handleFieldChange(index, 'rate', cleaned === '' ? '' : Math.max(0, Number(cleaned)));
                                          }}
                                          className={`${metalInput} w-32 text-right font-mono font-bold text-primary`}
                                        />
                                      </MetalField>
                                      <MetalField label="Charge Details / Remarks" className="flex-1 min-w-[200px]">
                                        <input
                                          value={item.specification || item.description || ''}
                                          onChange={(e) => handleFieldChange(index, 'specification', e.target.value)}
                                          placeholder="e.g. Transport from factory to site, crane loading..."
                                          className={metalInput}
                                        />
                                      </MetalField>
                                    </>
                                  ) : (
                                    <>
                                      <MetalField label="Specification" className="flex-1 min-w-[180px]">
                                        <input value={item.specification || ''} onChange={(e) => handleFieldChange(index, 'specification', e.target.value)} placeholder="Model, size, capacity…" className={metalInput} />
                                      </MetalField>
                                      <MetalField label="Wt / unit (kg)">
                                        <input
                                          type="number"
                                          min="0"
                                          step="0.01"
                                          placeholder="0.00"
                                          value={item.unitWeight ?? ''}
                                          onFocus={handleNumberInputFocus}
                                          onChange={(e) => {
                                            const raw = e.target.value;
                                            if (raw === '') {
                                              handleFieldChange(index, 'unitWeight', '');
                                              return;
                                            }
                                            const cleaned = sanitizeNumberInput(raw);
                                            if (cleaned !== raw) e.target.value = cleaned;
                                            handleFieldChange(index, 'unitWeight', cleaned === '' ? '' : Math.max(0, Number(cleaned)));
                                          }}
                                          className={`${metalInput} w-24 text-right`}
                                        />
                                      </MetalField>
                                    </>
                                  )
                                )}
                              </div>
                              {calc && (
                                <div className="flex flex-wrap items-end gap-2">
                                  {(form?.dims || []).map((dim) => (
                                    <MetalField key={dim} label={dimLabel(spec.form, dim)}>
                                      <input
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        placeholder="0"
                                        value={spec[dim] ?? ''}
                                        onFocus={handleNumberInputFocus}
                                        onChange={(e) => {
                                          const raw = e.target.value;
                                          if (raw === '') {
                                            handleSheetSpecChange(index, { [dim]: '' });
                                            return;
                                          }
                                          const cleaned = sanitizeNumberInput(raw);
                                          if (cleaned !== raw) e.target.value = cleaned;
                                          handleSheetSpecChange(index, { [dim]: cleaned === '' ? '' : Math.max(0, Number(cleaned)) });
                                        }}
                                        className={`${metalInput} w-24 text-right font-mono`}
                                      />
                                    </MetalField>
                                  ))}
                                  <MetalField label="Pieces">
                                    <input
                                      type="number"
                                      min="1"
                                      step="1"
                                      placeholder="1"
                                      value={spec.pieces ?? ''}
                                      onFocus={handleNumberInputFocus}
                                      onKeyDown={(e) => {
                                        if (e.key === '.' || e.key === '-' || e.key === '+' || e.key === 'e' || e.key === 'E') {
                                          e.preventDefault();
                                        }
                                      }}
                                      onChange={(e) => {
                                        const raw = e.target.value;
                                        if (raw === '') {
                                          handleSheetSpecChange(index, { pieces: '' });
                                          return;
                                        }
                                        const cleaned = sanitizeNumberInput(raw);
                                        if (cleaned !== raw) e.target.value = cleaned;
                                        handleSheetSpecChange(index, { pieces: cleaned === '' ? '' : Math.max(0, Math.floor(Number(cleaned))) });
                                      }}
                                      onBlur={() => {
                                        if (!spec.pieces || Number(spec.pieces) <= 0) {
                                          handleSheetSpecChange(index, { pieces: 1 });
                                        }
                                      }}
                                      className={`${metalInput} w-20 text-right font-mono`}
                                    />
                                  </MetalField>
                                  <MetalField label={auto !== null && !spec.weightManual ? 'Wt / piece (auto)' : 'Wt / piece (kg)'}>
                                    {auto !== null && !spec.weightManual ? (
                                      <div className="flex items-center gap-1.5">
                                        <span className={`${metalInput} w-24 text-right font-mono bg-soft`}>{formatKg(auto)}</span>
                                        <button type="button" onClick={() => handleSheetSpecChange(index, { weightManual: true, weightPerPiece: auto })} className="text-[11px] font-semibold normal-case text-primary hover:underline cursor-pointer">Edit</button>
                                      </div>
                                    ) : (
                                      <div className="flex items-center gap-1.5">
                                        <input
                                          type="number"
                                          min="0"
                                          step="0.001"
                                          placeholder="0.000"
                                          value={spec.weightPerPiece ?? ''}
                                          onFocus={handleNumberInputFocus}
                                          onChange={(e) => {
                                            const raw = e.target.value;
                                            if (raw === '') {
                                              handleSheetSpecChange(index, { weightManual: true, weightPerPiece: '' });
                                              return;
                                            }
                                            const cleaned = sanitizeNumberInput(raw);
                                            if (cleaned !== raw) e.target.value = cleaned;
                                            handleSheetSpecChange(index, { weightManual: true, weightPerPiece: cleaned === '' ? '' : Math.max(0, Number(cleaned)) });
                                          }}
                                          className={`${metalInput} w-24 text-right font-mono`}
                                        />
                                        {auto !== null && (
                                          <button type="button" onClick={() => handleSheetSpecChange(index, { weightManual: false })} className="text-[11px] font-semibold normal-case text-primary hover:underline cursor-pointer">Auto</button>
                                        )}
                                      </div>
                                    )}
                                  </MetalField>
                                  <MetalField label="Total weight">
                                    <span className="text-[12px] font-bold normal-case tracking-normal font-mono text-text py-1">{piece > 0 || lineKg > 0 ? formatKg(lineKg) : '—'}</span>
                                  </MetalField>
                                  <MetalField label="Bill by" className="ml-auto">
                                    <div className="inline-flex rounded-md border border-border/70 overflow-hidden" title={basisLocked ? 'Follows the inventory item\'s stock unit' : ''}>
                                      {[['kg', `Weight (${tenantCurrencySymbol()}/kg)`], ['pcs', `Piece (${tenantCurrencySymbol()}/pc)`]].map(([basis, label]) => (
                                        <button
                                          key={basis}
                                          type="button"
                                          disabled={basisLocked}
                                          onClick={() => handleSheetSpecChange(index, { basis })}
                                          className={`px-2.5 py-1 text-[11px] font-semibold normal-case tracking-normal transition ${
                                            (spec.basis || 'kg') === basis ? 'bg-primary text-white' : 'bg-card text-text hover:bg-card-hover'
                                          } ${basisLocked ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
                                        >
                                          {label}
                                        </button>
                                      ))}
                                    </div>
                                  </MetalField>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })()}

                    {/* Inline connector button to add another component to this machine */}
                    {!readOnly && (isLastChildOfMachine || isStandaloneMachineWithoutChildren) && (
                      <tr key={`add-part-btn-${targetMachineIdForSubAdd}`} className="bg-purple-500/[0.02] dark:bg-purple-950/10">
                        <td colSpan={8} className="px-3.5 py-1.5 border-b border-border/40">
                          <div className="pl-6 relative flex items-center gap-2">
                            <div className="absolute left-1.5 top-0 bottom-1/2 w-3.5 border-l-2 border-b-2 border-dashed border-purple-400/50 dark:border-purple-600/60 rounded-bl pointer-events-none" />
                            <button
                              type="button"
                              onClick={() => openStockPicker(targetMachineIdForSubAdd)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-bold text-purple-700 dark:text-purple-300 bg-purple-100/70 dark:bg-purple-900/40 hover:bg-purple-200 dark:hover:bg-purple-900/60 border border-dashed border-purple-300 dark:border-purple-700 rounded-lg transition cursor-pointer shadow-2xs"
                            >
                              <Boxes size={11} />
                              <span>+ Add Component to this Machine</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Action Footer & Summary */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pt-1">
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleAddItem()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl text-primary bg-primary-subtle border border-primary/20 hover:bg-primary hover:text-white transition cursor-pointer shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5"/>
              {allowCustomLines ? '+ Custom / New Product' : 'Add Line Item'}
            </button>
            {allowCustomLines && (
              <>
                <button type="button" onClick={() => onChange([...items, createMetalLine('Sheet Metal')])} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl text-text bg-card border border-border hover:bg-card-hover transition cursor-pointer shadow-2xs">
                  <Plus className="w-3.5 h-3.5"/> Sheet / Plate
                </button>
                <button type="button" onClick={() => onChange([...items, createMetalLine('Section / Pipe')])} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl text-text bg-card border border-border hover:bg-card-hover transition cursor-pointer shadow-2xs">
                  <Plus className="w-3.5 h-3.5"/> Section / Pipe
                </button>
                <button type="button" onClick={() => onChange([...items, createMetalLine('Fabrication')])} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl text-text bg-card border border-border hover:bg-card-hover transition cursor-pointer shadow-2xs">
                  <Plus className="w-3.5 h-3.5"/> Fabrication
                </button>
                <select
                  value=""
                  onChange={(e) => handleOpenChargeModal(e.target.value)}
                  aria-label="Add a processing or transport charge"
                  className="px-3 py-2 text-xs font-bold rounded-xl text-text bg-card border border-border hover:bg-card-hover transition cursor-pointer"
                >
                  <option value="">+ Processing / transport charge…</option>
                  {CHARGE_PRESETS.map((charge) => <option key={charge} value={charge}>{charge}</option>)}
                </select>
                <datalist id="metal-finishes">{METAL_FINISHES.map((f) => <option key={f} value={f} />)}</datalist>
              </>
            )}
            {!hideStock && (
            <button
              type="button"
              onClick={() => openStockPicker(null)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-xl text-purple-600 dark:text-purple-400 bg-purple-500/10 border border-purple-400/30 hover:bg-purple-600 hover:text-white transition cursor-pointer shadow-2xs"
            >
              <Boxes className="w-3.5 h-3.5"/>
              Stock Picker
            </button>
            )}
          </div>
        )}

        <div className="w-full sm:w-72 sm:ml-auto p-4 rounded-xl border border-border bg-card-alt shadow-xs space-y-2 text-xs">
          <div className="flex items-center justify-between text-text-secondary">
            <span>Subtotal:</span>
            <strong className="font-mono text-text">{formatTenantAmount(subtotal, { minDecimals: 2, maxDecimals: 2, space: false })}</strong>
          </div>
          {!isTransfer && totalDiscount > 0 && (
            <div className="flex items-center justify-between text-amber-600 dark:text-amber-400">
              <span>Total Discount:</span>
              <strong className="font-mono">-{formatTenantAmount(totalDiscount, { minDecimals: 2, maxDecimals: 2, space: false })}</strong>
            </div>
          )}
          {!isTransfer && (
            <div className="flex items-center justify-between text-text-secondary">
              <span>Estimated GST / Tax:</span>
              <strong className="font-mono text-text">{formatTenantAmount(totalTax, { minDecimals: 2, maxDecimals: 2, space: false })}</strong>
            </div>
          )}
          {/* Replaced: shown only when a line had a unit weight; kg-billed sheet lines have none.
          {allowCustomLines && displayItems.some((it) => Number(it.unitWeight) > 0) && ( ...Total Weight... )} */}
          {allowCustomLines && totalPieces > 0 && (
            <div className="flex items-center justify-between text-text-secondary">
              <span>Total Pieces:</span>
              <strong className="font-mono text-text">{totalPieces.toLocaleString('en-IN')}</strong>
            </div>
          )}
          {allowCustomLines && totalWeightKg > 0 && (
            <div className="flex items-center justify-between text-text-secondary">
              <span>Total Weight:</span>
              <strong className="font-mono text-text">{formatKg(totalWeightKg)}</strong>
            </div>
          )}
          <div className="pt-2 border-t border-border flex items-center justify-between font-bold text-sm text-text">
            <span>{isTransfer ? 'Total Transfer Value:' : 'Grand Total:'}</span>
            <strong className="font-mono text-primary">{formatTenantAmount(isTransfer ? subtotal : grandTotal, { minDecimals: 2, maxDecimals: 2, space: false })}</strong>
          </div>
        </div>
      </div>

      {/* Stock Item Picker Modal for adding any standalone stock item or machine component */}
      {isStockPickerOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-sm p-2 sm:p-4 animate-in fade-in duration-150">
          <div className="bg-card rounded-2xl border border-border shadow-2xl max-w-2xl w-full p-4 sm:p-6 space-y-4 max-h-[96vh] sm:max-h-[90vh] flex flex-col overflow-y-auto text-text">
            <div className="flex items-start sm:items-center justify-between gap-3 lg:gap-0 border-b border-border pb-3">
              <div className="min-w-0 lg:min-w-auto">
                <h3 className="font-bold text-base text-text flex items-center gap-2">
                  <Package className="text-purple-600 shrink-0" size={18} />
                  <span>
                    {stockPickerTargetMachineId
                      ? `Add Component to Machine`
                      : `Add Stock Item to Transaction`}
                  </span>
                </h3>
                <p className="text-xs text-muted">
                  {stockPickerTargetMachineId
                    ? 'Search and attach inventory parts directly into this machine bundle for this bill.'
                    : 'Search and insert any product or machine from active inventory.'}
                </p>
              </div>
              <button
                onClick={() => setIsStockPickerOpen(false)}
                className="text-muted hover:text-text cursor-pointer p-1 shrink-0 lg:shrink"
              >
                <X size={18} />
              </button>
            </div>

            {/* Destination Target Selector (if machines exist in document) */}
            {activeMachines.length > 0 && (
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 p-2.5 rounded-xl bg-purple-500/[0.05] dark:bg-purple-950/30 border border-purple-300/60 dark:border-purple-800 text-xs">
                <span className="font-bold text-text-secondary whitespace-nowrap">Target Destination:</span>
                <select
                  value={stockPickerTargetMachineId || 'top-level'}
                  onChange={(e) => setStockPickerTargetMachineId(e.target.value === 'top-level' ? null : e.target.value)}
                  className="flex-1 py-1.5 px-2.5 text-xs font-semibold rounded-lg border border-border bg-card text-text focus:outline-none focus:border-primary cursor-pointer"
                >
                  <option value="top-level">📦 New Top-Level Line Item (Independent)</option>
                  {activeMachines.map((m) => (
                    <option key={m.id} value={m.id}>
                      ⚙️ Sub-Component of: {m.name || m.description || m.sku} [{m.sku || 'Machine'}]
                    </option>
                  ))}
                </select>
                {stockPickerTargetMachineId && (
                  <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-bold text-purple-700 dark:text-purple-300 bg-purple-100 dark:bg-purple-900/50 px-2 py-0.5 rounded-full border border-purple-300 dark:border-purple-700 shrink-0">
                    <Boxes size={10} /> Attaching as Component
                  </span>
                )}
              </div>
            )}

            {/* 4-Level Inventory Category filter (when not locked to a single stage) */}
            {stageFilter === 'ALL' && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="font-semibold text-text-secondary mr-1">Inventory Category:</span>
                {[
                  { key: 'ALL', label: 'All Categories' },
                  { key: 'raw_material', label: 'Raw Material' },
                  { key: 'spare_part', label: 'Parts' },
                  { key: 'in_house_part', label: 'In-House Parts' },
                  { key: 'final_product', label: 'Final Products' },
                ].map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setPickerTier(t.key)}
                    className={`px-2.5 py-1 rounded-full border text-[11px] font-semibold transition cursor-pointer ${
                      pickerTier === t.key
                        ? 'bg-primary text-white border-primary'
                        : 'bg-soft text-text-secondary border-border hover:bg-card'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}

            {/* Filter controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
                <input
                  type="text"
                  placeholder="Search by part name or SKU..."
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  className="w-full pl-8 pr-3 py-2 border border-border rounded-xl bg-soft text-text text-xs focus:bg-card focus:outline-none focus:border-primary transition"
                  autoFocus
                />
              </div>
              <div>
                <select
                  value={pickerCategory}
                  onChange={(e) => {
                    setPickerCategory(e.target.value);
                    setPickerTypeCategoryId('All');
                  }}
                  className="w-full py-2 px-3 border border-border rounded-xl bg-soft text-text text-xs focus:bg-card focus:outline-none focus:border-primary transition font-medium cursor-pointer"
                >
                  <option value="All">All Categories</option>
                  {pickerMetals.map((metal) => (
                    <option key={metal.name} value={metal.name}>{metal.name} ({metal.count})</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Item types (Sheet, Pipe, Rod…) of the chosen metal */}
            {pickerMetalTypes.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="font-semibold text-text-secondary mr-1">{pickerCategory} type:</span>
                {[
                  { id: 'All', label: 'All', count: pickerMetals.find((m) => metalKey(m.name) === metalKey(pickerCategory))?.count ?? 0 },
                  ...pickerMetalTypes,
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setPickerTypeCategoryId(t.id)}
                    title={t.count === 0 ? `No items assigned to ${pickerCategory} → ${t.label} yet` : undefined}
                    className={`px-2.5 py-1 rounded-full border font-semibold transition cursor-pointer ${
                      pickerTypeCategoryId === t.id
                        ? 'bg-primary text-white border-primary'
                        : t.count === 0
                          ? 'bg-soft text-muted border-dashed border-border opacity-60 hover:opacity-100'
                          : 'bg-soft text-text border-border hover:bg-card-hover'
                    }`}
                  >
                    {t.label} <span className="font-mono opacity-80">({t.count})</span>
                  </button>
                ))}
              </div>
            )}

            {/* List of items */}
            <div className="max-h-64 overflow-y-auto border border-border rounded-xl divide-y divide-border bg-card">
              {filteredStockPickerItems.length === 0 ? (
                <div className="py-8 px-4 text-center text-muted text-xs">
                  {pickerCategory !== 'All' && !pickerSearch.trim() ? (
                    <>
                      No inventory items are assigned to{' '}
                      <strong className="text-text">
                        {pickerCategory}{pickerTypeCategory ? ` → ${categoryTypeLabel(pickerTypeCategory, itemTypes)}` : ''}
                      </strong>{' '}
                      yet.
                      <span className="block mt-1">Set this category on the item in Inventory → Product Master, then reopen the picker.</span>
                    </>
                  ) : (
                    'No inventory items match your search.'
                  )}
                </div>
              ) : (
                filteredStockPickerItems.map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => {
                      handleAddStockItem(it, stockPickerTargetMachineId);
                      setIsStockPickerOpen(false);
                      setPickerSearch('');
                    }}
                    className="w-full flex items-center justify-between gap-3 p-3 text-left hover:bg-card-hover transition cursor-pointer text-text group"
                  >
                    <div>
                      <div className="font-bold text-text flex items-center gap-2 group-hover:text-primary transition-colors">
                        {it.name}
                        {it.itemKind === 'Machine' && (
                          <span className="text-[11px] px-1.5 py-0.5 bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 rounded font-semibold">
                            Machine
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-muted flex items-center gap-2 mt-0.5">
                        <span className="font-mono">{it.sku}</span>
                        <span>•</span>
                        <span>{it.category}{it.itemType ? ` · ${it.itemType}` : ''}</span>
                        <span>•</span>
                        <span>Rate: {tenantCurrencySymbol()}{type === 'sales' ? it.sellingPrice : it.costPrice}</span>
                      </div>
                    </div>
                    <div className="text-right font-mono shrink-0">
                      <span className="text-xs font-bold text-text block">
                        {calculateItemStock?.(it.id, isTransfer ? sourceLocationId : null)?.available ?? it.availableQty ?? it.stock ?? 0} {it.salesUnit || it.uom || 'Unit'}
                      </span>
                      <span className="text-[11px] text-primary font-sans font-semibold group-hover:underline">
                        {stockPickerTargetMachineId ? '+ Attach to Machine' : '+ Insert Item'}
                      </span>
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="flex justify-end pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsStockPickerOpen(false)}
              >
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Charge Modal for Processing / Transport */}
      {chargeModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-sm p-4">
          <div className="bg-card text-card-foreground border border-border rounded-xl shadow-2xl w-full max-w-md p-6 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between border-b pb-3 border-border">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-primary/10 text-primary rounded-lg">
                  <Truck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-semibold text-base leading-tight">Add Processing / Transport Charge</h3>
                  <p className="text-xs text-muted-foreground">Charge will be added as a payable service line item</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setChargeModal(prev => ({ ...prev, isOpen: false }))}
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">
                  Charge Name / Service Description <span className="text-destructive">*</span>
                </label>
                <input
                  type="text"
                  value={chargeModal.chargeName}
                  onChange={(e) => setChargeModal(prev => ({ ...prev, chargeName: e.target.value }))}
                  placeholder="e.g. Transport & Delivery Charges"
                  className="w-full px-3 py-2 text-sm border rounded-md bg-background border-input focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">
                  Payable Value / Amount ({tenantCurrencySymbol()}) <span className="text-destructive">*</span>
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-xs text-muted-foreground">{tenantCurrencySymbol()}</span>
                  <input
                    type="number"
                    autoFocus
                    min="0"
                    step="any"
                    value={chargeModal.payableValue}
                    onChange={(e) => setChargeModal(prev => ({ ...prev, payableValue: e.target.value }))}
                    placeholder="0.00"
                    className="w-full pl-7 pr-3 py-2 text-sm border rounded-md bg-background border-input font-medium focus:outline-none focus:ring-2 focus:ring-primary"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleConfirmAddCharge();
                      }
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">
                    GST Rate (%)
                  </label>
                  <select
                    value={chargeModal.tax}
                    onChange={(e) => setChargeModal(prev => ({ ...prev, tax: Number(e.target.value) }))}
                    className="w-full px-3 py-2 text-sm border rounded-md bg-background border-input focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value={0}>0% (Exempt)</option>
                    <option value={5}>5%</option>
                    <option value={12}>12%</option>
                    <option value={18}>18% (Standard Service)</option>
                    <option value={28}>28%</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">
                    SAC / HSN Code
                  </label>
                  <input
                    type="text"
                    value={chargeModal.sacCode}
                    onChange={(e) => setChargeModal(prev => ({ ...prev, sacCode: e.target.value }))}
                    placeholder="e.g. 9965"
                    className="w-full px-3 py-2 text-sm border rounded-md bg-background border-input focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">
                  Notes / Vehicle / Route / Remarks (Optional)
                </label>
                <input
                  type="text"
                  value={chargeModal.notes}
                  onChange={(e) => setChargeModal(prev => ({ ...prev, notes: e.target.value }))}
                  placeholder="e.g. Vehicle no, destination address, etc."
                  className="w-full px-3 py-2 text-sm border rounded-md bg-background border-input focus:outline-none focus:ring-2 focus:ring-primary"
                />
              </div>

              {chargeModal.payableValue !== '' && Number(chargeModal.payableValue) > 0 && (
                <div className="p-2.5 rounded-md bg-muted/60 border border-border text-xs flex justify-between items-center">
                  <span className="text-muted-foreground">Total with GST:</span>
                  <span className="font-semibold text-primary">
                    {formatTenantAmount(Number(chargeModal.payableValue) * (1 + (Number(chargeModal.tax) || 0) / 100), { minDecimals: 2, maxDecimals: 2, space: false })}
                  </span>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setChargeModal(prev => ({ ...prev, isOpen: false }))}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleConfirmAddCharge}
                disabled={!chargeModal.chargeName.trim()}
              >
                Add to Estimate
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
