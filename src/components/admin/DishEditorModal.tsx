"use client";

import { Plus, Trash2, Upload, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { computeMinModifierDeltaMinor, toMinor } from "@/lib/domain/pricing";
import type { DietType, MenuItem, MenuModifierGroup } from "@/lib/domain/schemas";

interface DishEditorModalProps {
  dish: MenuItem | null;
  currencySymbol: string;
  existingCategories?: string[];
  onUploadImage: (file: File) => Promise<string | null>;
  onSave: (dish: MenuItem) => Promise<void>;
  onClose: () => void;
}

export function DishEditorModal({
  dish,
  currencySymbol,
  existingCategories,
  onUploadImage,
  onSave,
  onClose,
}: DishEditorModalProps) {
  const [name, setName] = useState(dish?.name || "");
  const [category, setCategory] = useState(dish?.category || "Mains");
  const [customCategories, setCustomCategories] = useState<string[]>([]);
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryInput, setNewCategoryInput] = useState("");
  const [prevCategory, setPrevCategory] = useState(dish?.category || "Mains");
  const [description, setDescription] = useState(dish?.description || "");

  const categoryOptions = Array.from(
    new Set(
      [
        ...(existingCategories ?? []),
        "Appetizers",
        "Mains",
        "Breads & Rice",
        "Beverages",
        "Desserts",
        ...customCategories,
        category,
      ]
        .map((c) => c.trim())
        .filter(Boolean)
    )
  );

  function commitNewCategory() {
    const clean = newCategoryInput.trim();
    if (!clean) {
      setCategory(prevCategory);
      setAddingCategory(false);
      setNewCategoryInput("");
      return;
    }
    setCustomCategories((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setCategory(clean);
    setNewCategoryInput("");
    setAddingCategory(false);
  }
  const [price, setPrice] = useState(dish ? String(dish.price) : "250");
  const [dietType, setDietType] = useState<DietType>(dish?.dietType || "veg");
  const [prepTimeMins, setPrepTimeMins] = useState(dish ? String(dish.prepTimeMins) : "15");
  const [availabilityWindow, setAvailabilityWindow] = useState(dish?.availabilityWindow || "");
  const [imageUrl, setImageUrl] = useState(dish?.imageUrl || "");
  const [available, setAvailable] = useState(dish?.available ?? true);
  const [modifiers, setModifiers] = useState<MenuModifierGroup[]>(
    dish?.modifiers ? structuredClone(dish.modifiers) : [],
  );
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [formError, setFormError] = useState("");

  function addGroup() {
    const idx = modifiers.length + 1;
    setModifiers((prev) => [
      ...prev,
      {
        id: `grp-${Date.now().toString(36)}-${idx}`,
        name: "Portion",
        required: false,
        maxSelect: 1,
        options: [{ id: `opt-${Date.now().toString(36)}`, label: "Regular", delta: 0 }],
      },
    ]);
  }

  function updateGroup(idx: number, patch: Partial<MenuModifierGroup>) {
    setModifiers((prev) => prev.map((g, i) => (i === idx ? { ...g, ...patch } : g)));
  }

  function removeGroup(idx: number) {
    setModifiers((prev) => prev.filter((_, i) => i !== idx));
  }

  function addOption(gIdx: number) {
    setModifiers((prev) =>
      prev.map((g, i) =>
        i === gIdx
          ? {
              ...g,
              options: [
                ...g.options,
                { id: `opt-${Date.now().toString(36)}-${g.options.length}`, label: "Option", delta: 0 },
              ],
            }
          : g,
      ),
    );
  }

  function updateOption(gIdx: number, oIdx: number, patch: { label?: string; delta?: number }) {
    setModifiers((prev) =>
      prev.map((g, i) =>
        i === gIdx
          ? {
              ...g,
              options: g.options.map((o, j) => (j === oIdx ? { ...o, ...patch } : o)),
            }
          : g,
      ),
    );
  }

  function removeOption(gIdx: number, oIdx: number) {
    setModifiers((prev) =>
      prev.map((g, i) =>
        i === gIdx ? { ...g, options: g.options.filter((_, j) => j !== oIdx) } : g,
      ),
    );
  }

  async function handleFile(file: File) {
    setUploading(true);
    const url = await onUploadImage(file);
    if (url) setImageUrl(url);
    setUploading(false);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setFormError("");
    const cleanedMods = modifiers
      .map((g) => ({
        ...g,
        name: g.name.trim() || "Option",
        options: g.options.filter((o) => o.label.trim().length > 0),
      }))
      .filter((g) => g.options.length > 0);

    const parsedPrice = Math.max(0, Number(price) || 0);
    if (toMinor(parsedPrice) + computeMinModifierDeltaMinor(cleanedMods) < 0) {
      setFormError("Negative modifier discounts cannot make a dish's unit price below 0.");
      return;
    }

    setSaving(true);
    try {
      await onSave({
        itemId: dish?.itemId || `ITM-${Date.now().toString().slice(-6)}`,
        category: category.trim() || "Mains",
        name: name.trim(),
        description: description.trim(),
        price: parsedPrice,
        dietType,
        imageUrl: imageUrl.trim(),
        available,
        prepTimeMins: Math.max(1, Math.min(180, Math.round(Number(prepTimeMins) || 15))),
        sortOrder: dish?.sortOrder ?? 100,
        modifiers: cleanedMods,
        availabilityWindow: availabilityWindow.trim(),
        translations: dish?.translations ?? {},
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dish-editor-title"
      onClick={onClose}
    >
      <div
        className="animate-sheet max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sheet)] sm:rounded-[var(--radius-lg)] text-start safe-pb"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
          <h2 id="dish-editor-title" className="font-display text-lg font-semibold">
            {dish ? `Edit Dish (${dish.name})` : "Add Menu Item"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dish editor"
            className="touch-target inline-flex items-center justify-center"
          >
            <X className="h-5 w-5" strokeWidth={1.75} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Dish Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
              />
            </div>

            <div>
              <label
                htmlFor="dish-category-select"
                className="block text-xs font-semibold uppercase text-[var(--text-secondary)]"
              >
                Category
              </label>
              <div className="mt-1 flex items-center gap-2">
                <select
                  id="dish-category-select"
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value);
                    if (addingCategory) {
                      setAddingCategory(false);
                      setNewCategoryInput("");
                    }
                  }}
                  className="min-h-[44px] min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
                >
                  {categoryOptions.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setPrevCategory(category);
                    setNewCategoryInput("");
                    setAddingCategory(true);
                  }}
                  className="press-feedback inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs font-semibold hover:bg-[var(--bg-elevated)]"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>New Type</span>
                </button>
              </div>
              {addingCategory && (
                <div className="mt-2 flex items-center gap-2">
                  <input
                    id="dish-category-new-input"
                    type="text"
                    autoFocus
                    value={newCategoryInput}
                    onChange={(e) => {
                      const next = e.target.value;
                      setNewCategoryInput(next);
                      setCategory(next.trim() || prevCategory);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitNewCategory();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setCategory(prevCategory);
                        setNewCategoryInput("");
                        setAddingCategory(false);
                      }
                    }}
                    placeholder="New category name"
                    className="min-h-[44px] min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-page)] px-3 text-sm focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={commitNewCategory}
                    className="press-feedback min-h-[44px] shrink-0 rounded-[var(--radius-sm)] bg-[var(--accent)] px-3 text-xs font-bold text-[#14110f]"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCategory(prevCategory);
                      setNewCategoryInput("");
                      setAddingCategory(false);
                    }}
                    className="press-feedback min-h-[44px] shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3 text-xs font-semibold text-[var(--text-secondary)]"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
              Description
            </label>
            <textarea
              rows={2}
              maxLength={240}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Ingredients, preparation style, allergens"
              className="mt-1 w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 py-2 text-sm"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Price ({currencySymbol})
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Diet Type
              </label>
              <select
                value={dietType}
                onChange={(e) => setDietType(e.target.value as DietType)}
                className="mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
              >
                <option value="veg">Vegetarian</option>
                <option value="vegan">Vegan</option>
                <option value="egg">Contains Egg</option>
                <option value="non-veg">Non-Vegetarian</option>
                <option value="none">Beverage / General</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Prep Time (min)
              </label>
              <input
                type="number"
                min="1"
                max="180"
                value={prepTimeMins}
                onChange={(e) => setPrepTimeMins(e.target.value)}
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                Hours Window
              </label>
              <input
                type="text"
                value={availabilityWindow}
                onChange={(e) => setAvailabilityWindow(e.target.value)}
                placeholder="07:00-11:30"
                className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              placeholder="Image URL (/api/uploads/... or https://...)"
              className="min-h-[44px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
            />
            <label className="press-feedback inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs font-semibold">
              <Upload className="h-4 w-4" strokeWidth={1.75} />
              <span>{uploading ? "Uploading..." : "Upload Image"}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFile(f);
                }}
              />
            </label>
          </div>

          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={available}
              onChange={(e) => setAvailable(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]"
            />
            In Stock / Visible for Ordering
          </label>

          {/* Modifiers & Variants Builder */}
          <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold">Customizations & Modifiers</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Portion sizes, spice levels, or paid add-ons.
                </p>
              </div>
              <button
                type="button"
                onClick={addGroup}
                className="inline-flex min-h-[38px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3 text-xs font-semibold"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                Add Group
              </button>
            </div>

            {modifiers.map((grp, gIdx) => (
              <div
                key={grp.id}
                className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-page)] p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={grp.name}
                    onChange={(e) => updateGroup(gIdx, { name: e.target.value })}
                    placeholder="Group name (Portion)"
                    className="min-h-[38px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-xs font-semibold"
                  />
                  <label className="inline-flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={grp.required}
                      onChange={(e) => updateGroup(gIdx, { required: e.target.checked })}
                      className="h-3.5 w-3.5 accent-[var(--accent)]"
                    />
                    Required
                  </label>
                  <label className="inline-flex items-center gap-1 text-xs">
                    <span>Max:</span>
                    <input
                      type="number"
                      min="1"
                      max="10"
                      value={grp.maxSelect}
                      onChange={(e) =>
                        updateGroup(gIdx, { maxSelect: Math.max(1, Number(e.target.value) || 1) })
                      }
                      className="font-mono-tabular w-12 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 py-1 text-xs"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => removeGroup(gIdx)}
                    aria-label="Remove modifier group"
                    className="text-[var(--status-danger)] p-1"
                  >
                    <Trash2 className="h-4 w-4" strokeWidth={1.75} />
                  </button>
                </div>

                <div className="space-y-1.5 ps-2">
                  {grp.options.map((opt, oIdx) => (
                    <div key={opt.id} className="flex items-center gap-2">
                      <input
                        type="text"
                        value={opt.label}
                        onChange={(e) => updateOption(gIdx, oIdx, { label: e.target.value })}
                        placeholder="Option label"
                        className="min-h-[36px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs"
                      />
                      <input
                        type="number"
                        step="0.01"
                        value={opt.delta}
                        onChange={(e) =>
                          updateOption(gIdx, oIdx, { delta: Number(e.target.value) || 0 })
                        }
                        placeholder="+/- Price"
                        className="font-mono-tabular min-h-[36px] w-24 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => removeOption(gIdx, oIdx)}
                        aria-label="Remove option"
                        className="text-[var(--text-muted)] p-1"
                      >
                        <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => addOption(gIdx)}
                    className="text-xs font-semibold text-[var(--accent)]"
                  >
                    + Add Option
                  </button>
                </div>
              </div>
            ))}
          </div>

          {formError && (
            <p
              role="alert"
              className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs font-medium text-[var(--status-danger)]"
            >
              {formError}
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-4 text-xs font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] rounded-[var(--radius-sm)] bg-[var(--accent)] px-5 text-xs font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
            >
              {saving ? "Saving..." : dish ? "Update Dish" : "Add Dish"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
