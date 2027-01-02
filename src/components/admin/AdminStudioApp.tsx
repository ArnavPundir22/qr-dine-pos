"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import Image from "next/image";
import {
  AlertCircle,
  Archive,
  BarChart3,
  BellRing,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Loader2,
  LogOut,
  Pencil,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  Star,
  Trash2,
  Upload,
  Utensils,
  Volume2,
  VolumeX,
} from "lucide-react";
import QRCode from "qrcode";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DishEditorModal } from "@/components/admin/DishEditorModal";
import { PanelErrorBoundary } from "@/components/ErrorBoundary";
import { InlinePinGate } from "@/components/staff/InlinePinGate";
import {
  bindAutoAudioUnlock,
  playBellChime,
  refreshStaffSession,
  setAudioMuted,
  staffFetch,
  unlockShiftAudio,
} from "@/lib/client/api";
import { getContrastForeground, normalizeHexColor } from "@/lib/domain/contrast";
import type {
  CouponRecord,
  DirtyRowWarning,
  FeedbackRecord,
  MenuItem,
  OrderRecord,
  PaymentMode,
  PaymentProvider,
  TableRecord,
} from "@/lib/domain/schemas";

interface AdminOverview {
  venue: {
    slug: string;
    sheetId: string;
    restaurantName: string;
    tagline: string;
    logoUrl: string;
    brandColor: string;
    gstNumber: string;
    currencySymbol: string;
    currencyCode: string;
    taxPercent: number;
    serviceChargePercent: number;
    isOpen: boolean;
    roomServiceEnabled: boolean;
    groupTableView: boolean;
    waiterCooldownSec: number;
    autoPrintKot: boolean;
    paymentMode: PaymentMode;
    payBeforeKitchen: boolean;
    paymentProvider: PaymentProvider;
    paymentKeyId: string;
    hasPaymentSecret: boolean;
    hasPaymentWebhookSecret: boolean;
    upiVpa: string;
    upiQrUrl: string;
    telegramChatId: string;
    telegramKitchenChatId: string;
    telegramWaiterChatId: string;
    telegramEnabled: boolean;
    timezone: string;
    supportedLocales: string[];
  };
  tables: (TableRecord & { sig: string; qrUrl: string })[];
  menu: MenuItem[];
  coupons: CouponRecord[];
  warnings: DirtyRowWarning[];
  orders: OrderRecord[];
  feedback: FeedbackRecord[];
  dlqCount: number;
  loadedAt: string;
  fromFallbackSnapshot: boolean;
}

interface AnalyticsData {
  orderCount: number;
  grossRevenue: number;
  paidRevenue: number;
  onlineRevenue: number;
  counterRevenue: number;
  avgWaiterSlaSec: number;
  avgRating: number;
  feedbackCount: number;
  topDishes: { name: string; qty: number; revenue: number }[];
}

type AdminTab = "overview" | "qr" | "menu" | "settings";

function nextTableStartForPrefix(tables: { tableId: string }[], prefix: string): number {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escaped}(\\d+)$`, "i");
  let maxNum = 0;
  for (const t of tables) {
    const m = re.exec(t.tableId.trim());
    if (m?.[1]) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return maxNum + 1;
}

function deriveTableLabel(cleanId: string, type: "table" | "room"): string {
  const m = cleanId.match(/^([A-Za-z_-]*?)(\d+)$/);
  const num = m?.[2] ? Number(m[2]) : null;
  const isRoom = type === "room" || /^r/i.test(cleanId);
  if (num !== null && Number.isFinite(num)) {
    return isRoom ? `Room ${num}` : `Table ${num}`;
  }
  return cleanId;
}

export function AdminStudioApp({
  slug,
  initiallyAuthenticated,
}: {
  slug: string;
  initiallyAuthenticated: boolean;
}) {
  const [authed, setAuthed] = useState(initiallyAuthenticated);
  const [tab, setTab] = useState<AdminTab>("overview");
  const [data, setData] = useState<AdminOverview | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [qrImages, setQrImages] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [soundMuted, setSoundMuted] = useState(false);
  const [sseEpoch, setSseEpoch] = useState(0);
  const historyScrollRef = useRef<HTMLDivElement>(null);
  const lastErrRefreshRef = useRef(0);

  // Single + batch Table states
  const [newTableId, setNewTableId] = useState("");
  const [newTableLabel, setNewTableLabel] = useState("");
  const [newTableZone, setNewTableZone] = useState("Main Hall");
  const [newTableType, setNewTableType] = useState<"table" | "room">("table");
  const [batchPrefix, setBatchPrefix] = useState("T");
  const [batchStart, setBatchStart] = useState("1");
  const [batchCount, setBatchCount] = useState("5");
  const [batchZone, setBatchZone] = useState("Main Dining");
  const [batchType, setBatchType] = useState<"table" | "room">("table");
  const [qrFeedback, setQrFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const batchStartEditedRef = useRef(false);

  // Dish editor modal & menu filter state
  const [editingDish, setEditingDish] = useState<MenuItem | "new" | null>(null);
  const [menuCategory, setMenuCategory] = useState("All");
  const [menuSearch, setMenuSearch] = useState("");

  // Coupon state
  const [newCouponCode, setNewCouponCode] = useState("");
  const [newCouponType, setNewCouponType] = useState<"percent" | "flat">("percent");
  const [newCouponValue, setNewCouponValue] = useState("10");
  const [newCouponMinOrder, setNewCouponMinOrder] = useState("0");
  const [newCouponMaxDiscount, setNewCouponMaxDiscount] = useState("200");
  const [newCouponExpires, setNewCouponExpires] = useState("");

  // Settings form
  const [settingsForm, setSettingsForm] = useState<Record<string, unknown>>({});
  const [detectedChats, setDetectedChats] = useState<
    { chatId: string; title: string; type: string; lastSeenAt: string }[]
  >([]);
  const [tgFeedback, setTgFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [payFeedback, setPayFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [newPrintToken, setNewPrintToken] = useState("");
  const [originBase, setOriginBase] = useState("");

  useEffect(() => {
    if (typeof window !== "undefined") setOriginBase(window.location.origin);
  }, []);

  const loadAll = useCallback(async () => {
    setBusy("load");
    setErrorMsg("");
    try {
      const [ovRes, anRes] = await Promise.all([
        staffFetch(slug, `/api/r/${slug}/admin/overview`),
        staffFetch(slug, `/api/r/${slug}/admin/analytics`),
      ]);
      if (ovRes.status === 401 || anRes.status === 401) {
        setAuthed(false);
        return;
      }
      if (!ovRes.ok) {
        setErrorMsg("Failed to load admin overview.");
        return;
      }
      const ov = (await ovRes.json()) as AdminOverview;
      setData(ov);
      setSettingsForm({
        restaurantName: ov.venue.restaurantName,
        tagline: ov.venue.tagline,
        logoUrl: ov.venue.logoUrl,
        brandColor: ov.venue.brandColor,
        gstNumber: ov.venue.gstNumber,
        currencySymbol: ov.venue.currencySymbol,
        currencyCode: ov.venue.currencyCode,
        timezone: ov.venue.timezone,
        taxPercent: ov.venue.taxPercent,
        serviceChargePercent: ov.venue.serviceChargePercent,
        isOpen: ov.venue.isOpen,
        roomServiceEnabled: ov.venue.roomServiceEnabled,
        groupTableView: ov.venue.groupTableView,
        waiterCooldownSec: ov.venue.waiterCooldownSec,
        autoPrintKot: ov.venue.autoPrintKot,
        paymentMode: ov.venue.paymentMode,
        payBeforeKitchen: ov.venue.payBeforeKitchen,
        paymentProvider: ov.venue.paymentProvider,
        paymentKeyId: ov.venue.paymentKeyId,
        paymentSecretPlain: "",
        paymentWebhookSecretPlain: "",
        upiVpa: ov.venue.upiVpa,
        upiQrUrl: ov.venue.upiQrUrl ?? "",
        telegramChatId: ov.venue.telegramChatId,
        telegramKitchenChatId: ov.venue.telegramKitchenChatId ?? "",
        telegramWaiterChatId: ov.venue.telegramWaiterChatId ?? "",
        telegramEnabled: ov.venue.telegramEnabled,
        staffPin: "",
        kitchenPin: "",
        adminPin: "",
      });

      if (anRes.ok) {
        setAnalytics((await anRes.json()) as AnalyticsData);
      }

      const imgs: Record<string, string> = {};
      await Promise.all(
        ov.tables.map(async (t) => {
          imgs[t.tableId] = await QRCode.toDataURL(t.qrUrl, {
            width: 320,
            margin: 1,
            color: { dark: "#181512", light: "#FFFFFF" },
          });
        }),
      );
      setQrImages(imgs);
    } catch {
      setErrorMsg("Network error loading admin studio.");
    } finally {
      setBusy("");
    }
  }, [slug]);

  useEffect(() => {
    if (!authed) return;
    void loadAll();
    const unbindAudio = bindAutoAudioUnlock("admin", (active, muted) => {
      setSoundEnabled(active);
      setSoundMuted(muted);
    });
    const es = new EventSource(`/api/r/${slug}/staff/stream`, { withCredentials: true });
    es.onerror = () => {
      const now = Date.now();
      if (now - lastErrRefreshRef.current > 12_000) {
        lastErrRefreshRef.current = now;
        void refreshStaffSession(slug).then((ok) => {
          if (ok) setSseEpoch((k) => k + 1);
        });
      }
    };
    es.addEventListener("order.created", (e: MessageEvent) => {
      const order = JSON.parse(e.data) as OrderRecord;
      setData((prev) =>
        prev
          ? {
              ...prev,
              orders: [order, ...prev.orders.filter((o) => o.orderId !== order.orderId)],
            }
          : prev,
      );
      playBellChime("admin_order", "admin");
    });
    es.addEventListener("call.created", () => {
      playBellChime("admin_alert", "admin");
    });
    const refreshTimer = setInterval(() => {
      void refreshStaffSession(slug);
    }, 12 * 60_000);
    return () => {
      clearInterval(refreshTimer);
      es.close();
      unbindAudio();
    };
  }, [authed, loadAll, slug, sseEpoch]);

  function toggleAdminSound() {
    if (soundEnabled && !soundMuted) {
      setAudioMuted(true, "admin");
      setSoundMuted(true);
      setSoundEnabled(false);
      return;
    }
    setAudioMuted(false, "admin");
    const ok = unlockShiftAudio();
    setSoundMuted(false);
    setSoundEnabled(ok);
    if (ok) {
      playBellChime("admin_alert", "admin");
      setStatusMsg("Loud admin notification chimes active.");
    }
  }

  function testAdminBell() {
    setAudioMuted(false, "admin");
    const ok = unlockShiftAudio();
    setSoundMuted(false);
    setSoundEnabled(ok);
    if (ok) {
      playBellChime("admin_alert", "admin");
      setStatusMsg("Testing loud admin alert chime.");
    }
  }

  const orderVirtualizer = useVirtualizer({
    count: data?.orders.length ?? 0,
    getScrollElement: () => historyScrollRef.current,
    estimateSize: () => 56,
    overscan: 8,
  });

  async function syncSheetNow() {
    setBusy("sync");
    setStatusMsg("");
    setErrorMsg("");
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/sync`, { method: "POST" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (!res.ok) {
        setErrorMsg("Sheet sync failed.");
        return;
      }
      setStatusMsg("Synced latest menu, tables, and coupons.");
      await loadAll();
    } catch {
      setErrorMsg("Network error syncing sheet.");
    } finally {
      setBusy("");
    }
  }

  async function retryDlq() {
    setBusy("dlq");
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/dlq/retry`, { method: "POST" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok) {
        const body = (await res.json()) as { replayed: number; remaining: number };
        setStatusMsg(`DLQ replay finished: ${body.replayed} synced, ${body.remaining} remaining.`);
        await loadAll();
      } else {
        setErrorMsg("Failed to replay sync queue.");
      }
    } catch {
      setErrorMsg("Network error while replaying sync queue.");
    } finally {
      setBusy("");
    }
  }

  async function runArchive() {
    setBusy("archive");
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/archive`, { method: "POST" });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok) {
        const body = (await res.json()) as { archivedOrders: number; archivedCalls: number };
        setStatusMsg(
          `Archived ${body.archivedOrders} orders and ${body.archivedCalls} waiter calls older than 30 days.`,
        );
        await loadAll();
      } else {
        setErrorMsg("Archiving failed.");
      }
    } catch {
      setErrorMsg("Network error while archiving old records.");
    } finally {
      setBusy("");
    }
  }

  function exportOrdersCsv() {
    if (!data || data.orders.length === 0) return;
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const headers = [
      "Order ID",
      "Created At",
      "Local Date",
      "Table",
      "Guest",
      "Items",
      "Subtotal",
      "Discount",
      "Coupon",
      "Tax",
      "Service Charge",
      "Total",
      "Status",
      "Payment Status",
      "Payment Method",
      "Payment Txn",
    ];
    const rows = data.orders.map((o) =>
      [
        o.orderId,
        o.createdAt,
        o.localDate,
        o.tableLabel,
        o.customerName,
        o.itemsSummary,
        o.subtotal.toFixed(2),
        o.discountAmount.toFixed(2),
        o.couponCode,
        o.tax.toFixed(2),
        o.serviceCharge.toFixed(2),
        o.total.toFixed(2),
        o.status,
        o.paymentStatus,
        o.paymentMethod,
        o.paymentTxnId,
      ]
        .map(esc)
        .join(","),
    );
    const csv = [headers.map(esc).join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  useEffect(() => {
    if (!data || batchStartEditedRef.current) return;
    const prefix =
      batchPrefix.trim().replace(/[^A-Za-z0-9_-]/g, "") || (batchType === "room" ? "R" : "T");
    setBatchStart(String(nextTableStartForPrefix(data.tables, prefix)));
  }, [data, batchPrefix, batchType]);

  async function saveTablesList(nextTables: TableRecord[], message: string) {
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/tables`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(nextTables),
      });
      if (res.status === 401) {
        setAuthed(false);
        return false;
      }
      if (res.ok) {
        setStatusMsg(message);
        setQrFeedback({ kind: "ok", text: message });
        await loadAll();
        return true;
      }
      const errBody = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      const msg = errBody.error?.message || "Failed to update tables.";
      setErrorMsg(msg);
      setQrFeedback({ kind: "err", text: msg });
      return false;
    } catch {
      const msg = "Network error while updating tables.";
      setErrorMsg(msg);
      setQrFeedback({ kind: "err", text: msg });
      return false;
    }
  }

  async function addTable() {
    if (!data) return;
    setErrorMsg("");
    setStatusMsg("");
    setQrFeedback(null);
    const cleanId = newTableId.trim().replace(/[^A-Za-z0-9_-]/g, "");
    if (!cleanId) {
      const msg = "Enter a Table or Room ID (e.g. T09 or R301).";
      setErrorMsg(msg);
      setQrFeedback({ kind: "err", text: msg });
      return;
    }
    if (cleanId.length > 16) {
      const msg = "Table/Room ID must be 16 characters or fewer.";
      setErrorMsg(msg);
      setQrFeedback({ kind: "err", text: msg });
      return;
    }
    setBusy("add-table");
    try {
      if (data.tables.some((t) => t.tableId.toLowerCase() === cleanId.toLowerCase())) {
        const msg = `Table/Room ID "${cleanId}" already exists.`;
        setErrorMsg(msg);
        setQrFeedback({ kind: "err", text: msg });
        return;
      }
      const base = data.tables.map(({ tableId, label, zone, type, active, qrVersion }) => ({
        tableId,
        label,
        zone,
        type,
        active,
        qrVersion,
      }));
      const derivedLabel = newTableLabel.trim() || deriveTableLabel(cleanId, newTableType);
      const ok = await saveTablesList(
        [
          ...base,
          {
            tableId: cleanId,
            label: derivedLabel,
            zone: newTableZone.trim() || "Main",
            type: newTableType,
            active: true,
            qrVersion: 1,
          },
        ],
        `Added ${derivedLabel} (${cleanId}).`,
      );
      if (ok) {
        setNewTableId("");
        setNewTableLabel("");
      }
    } finally {
      setBusy("");
    }
  }

  async function batchGenerateTables() {
    if (!data) return;
    setErrorMsg("");
    setStatusMsg("");
    setQrFeedback(null);
    const count = Math.max(1, Math.min(50, Number(batchCount) || 1));
    const start = Math.max(1, Number(batchStart) || 1);
    const rawPrefix =
      batchPrefix.trim().replace(/[^A-Za-z0-9_-]/g, "") || (batchType === "room" ? "R" : "T");
    const prefix = rawPrefix.slice(0, 10);
    setBusy("batch-tables");

    const base = data.tables.map(({ tableId, label, zone, type, active, qrVersion }) => ({
      tableId,
      label,
      zone,
      type,
      active,
      qrVersion,
    }));
    const existingIds = new Set(base.map((t) => t.tableId.toUpperCase()));
    const added: TableRecord[] = [];
    const candidateIds: string[] = [];
    let skipped = 0;
    for (let i = 0; i < count; i++) {
      const n = start + i;
      const padded = batchType === "table" && n < 10 ? `0${n}` : String(n);
      const id = `${prefix}${padded}`.slice(0, 16);
      candidateIds.push(id);
      if (existingIds.has(id.toUpperCase())) {
        skipped += 1;
        continue;
      }
      existingIds.add(id.toUpperCase());
      added.push({
        tableId: id,
        label: batchType === "room" ? `Room ${n}` : `Table ${n}`,
        zone: batchZone.trim() || "Main",
        type: batchType,
        active: true,
        qrVersion: 1,
      });
    }
    if (added.length === 0) {
      const nextFree = nextTableStartForPrefix(data.tables, prefix);
      const rangeLabel =
        candidateIds.length > 1
          ? `${candidateIds[0]}–${candidateIds[candidateIds.length - 1]}`
          : candidateIds[0] || "";
      const msg = `All IDs in ${rangeLabel} already exist. Use Start # ${nextFree} or higher.`;
      setErrorMsg(msg);
      setQrFeedback({ kind: "err", text: msg });
      setBusy("");
      return;
    }

    const msg =
      skipped > 0
        ? `Added ${added.length} tables/rooms (${skipped} existing skipped).`
        : `Added ${added.length} tables/rooms.`;
    const ok = await saveTablesList([...base, ...added], msg);
    if (ok) {
      batchStartEditedRef.current = false;
    }
    setBusy("");
  }

  async function toggleTableActive(targetId: string) {
    if (!data) return;
    setBusy(`tbl-${targetId}`);
    try {
      const next = data.tables.map(({ tableId, label, zone, type, active, qrVersion }) => ({
        tableId,
        label,
        zone,
        type,
        active: tableId === targetId ? !active : active,
        qrVersion,
      }));
      await saveTablesList(next, `Updated status for ${targetId}.`);
    } finally {
      setBusy("");
    }
  }

  async function deleteTable(targetId: string) {
    if (!data) return;
    setBusy(`del-tbl-${targetId}`);
    try {
      const next = data.tables
        .filter((t) => t.tableId !== targetId)
        .map(({ tableId, label, zone, type, active, qrVersion }) => ({
          tableId,
          label,
          zone,
          type,
          active,
          qrVersion,
        }));
      await saveTablesList(next, `Removed ${targetId}.`);
    } finally {
      setBusy("");
    }
  }

  async function rotateTableQr(tableId: string) {
    setBusy(`rot-${tableId}`);
    try {
      const res = await staffFetch(
        slug,
        `/api/r/${slug}/admin/tables/${encodeURIComponent(tableId)}/rotate-qr`,
        { method: "POST" },
      );
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok) {
        setStatusMsg(`Rotated QR signature for ${tableId}. Previous tent card is now revoked.`);
        await loadAll();
      } else {
        setErrorMsg(`Failed to rotate QR for ${tableId}.`);
      }
    } catch {
      setErrorMsg("Network error while rotating QR.");
    } finally {
      setBusy("");
    }
  }

  async function saveMenuArray(next: MenuItem[], message: string) {
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/menu`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      if (res.status === 401) {
        setAuthed(false);
        return false;
      }
      if (res.ok) {
        setStatusMsg(message);
        await loadAll();
        return true;
      }
      setErrorMsg("Failed to update menu.");
      return false;
    } catch {
      setErrorMsg("Network error updating menu.");
      return false;
    }
  }

  async function toggleDishAvailability(itemId: string) {
    if (!data) return;
    setBusy(`dish-${itemId}`);
    try {
      const next = data.menu.map((m) =>
        m.itemId === itemId ? { ...m, available: !m.available } : m,
      );
      await saveMenuArray(next, "Menu availability updated.");
    } finally {
      setBusy("");
    }
  }

  async function saveEditedDish(savedDish: MenuItem) {
    if (!data) return;
    const exists = data.menu.some((m) => m.itemId === savedDish.itemId);
    const next = exists
      ? data.menu.map((m) => (m.itemId === savedDish.itemId ? savedDish : m))
      : [...data.menu, savedDish];
    const ok = await saveMenuArray(next, exists ? `Updated ${savedDish.name}.` : `Added ${savedDish.name}.`);
    if (ok) setEditingDish(null);
  }

  async function deleteDish(itemId: string) {
    if (!data) return;
    setBusy(`del-dish-${itemId}`);
    try {
      const next = data.menu.filter((m) => m.itemId !== itemId);
      await saveMenuArray(next, "Dish removed from menu.");
    } finally {
      setBusy("");
    }
  }

  async function uploadImageFile(file: File): Promise<string | null> {
    setErrorMsg("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await staffFetch(slug, `/api/r/${slug}/admin/upload`, {
        method: "POST",
        body: fd,
      });
      if (res.status === 401) {
        setAuthed(false);
        return null;
      }
      const body = (await res.json().catch(() => ({}))) as {
        url?: string;
        warning?: string;
        error?: { message?: string };
      };
      if (!res.ok || !body.url) {
        setErrorMsg(body.error?.message || "Image upload failed.");
        return null;
      }
      setStatusMsg(body.warning ? `Image uploaded — ${body.warning}` : "Image uploaded.");
      return body.url;
    } catch {
      setErrorMsg("Network error uploading image.");
      return null;
    }
  }

  async function saveCouponsList(next: CouponRecord[], message: string) {
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/coupons`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      if (res.status === 401) {
        setAuthed(false);
        return false;
      }
      if (res.ok) {
        setStatusMsg(message);
        await loadAll();
        return true;
      }
      setErrorMsg("Failed to save coupons.");
      return false;
    } catch {
      setErrorMsg("Network error saving coupons.");
      return false;
    }
  }

  async function addCoupon() {
    if (!data || !newCouponCode.trim()) return;
    const cleanCode = newCouponCode.trim().toUpperCase();
    if (data.coupons.some((c) => c.code === cleanCode)) {
      setErrorMsg(`Coupon "${cleanCode}" already exists.`);
      return;
    }
    setBusy("add-coupon");
    try {
      const next: CouponRecord[] = [
        ...data.coupons,
        {
          code: cleanCode,
          discountType: newCouponType,
          discountValue: Math.max(1, Number(newCouponValue) || 10),
          minOrderAmount: Math.max(0, Number(newCouponMinOrder) || 0),
          maxDiscount: newCouponType === "percent" ? Math.max(0, Number(newCouponMaxDiscount) || 0) : 0,
          expiresAt: newCouponExpires ? `${newCouponExpires}T23:59:59Z` : "",
          active: true,
        },
      ];
      if (await saveCouponsList(next, `Coupon ${cleanCode} saved.`)) {
        setNewCouponCode("");
      }
    } finally {
      setBusy("");
    }
  }

  async function saveSettings() {
    setBusy("settings");
    setStatusMsg("");
    setErrorMsg("");
    setPayFeedback(null);
    const payload = { ...settingsForm };
    if (!payload.paymentSecretPlain) delete payload.paymentSecretPlain;
    if (!payload.paymentWebhookSecretPlain) delete payload.paymentWebhookSecretPlain;
    if (!payload.staffPin) delete payload.staffPin;
    if (!payload.kitchenPin) delete payload.kitchenPin;
    if (!payload.adminPin) delete payload.adminPin;

    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok) {
        setStatusMsg("Settings saved.");
        setPayFeedback({ kind: "ok", text: "Payment & UPI checkout settings saved." });
        await loadAll();
      } else {
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        const msg = body.error?.message || "Failed to save settings.";
        setErrorMsg(msg);
        setPayFeedback({ kind: "err", text: msg });
      }
    } catch {
      const msg = "Network error saving settings.";
      setErrorMsg(msg);
      setPayFeedback({ kind: "err", text: msg });
    } finally {
      setBusy("");
    }
  }

  async function persistTelegramFields(): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          telegramChatId: String(settingsForm.telegramChatId ?? "").trim(),
          telegramKitchenChatId: String(settingsForm.telegramKitchenChatId ?? "").trim(),
          telegramWaiterChatId: String(settingsForm.telegramWaiterChatId ?? "").trim(),
          telegramEnabled: Boolean(settingsForm.telegramEnabled),
        }),
      });
      if (res.status === 401) {
        setAuthed(false);
        return { ok: false, error: "Session expired. Please sign in again." };
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        return { ok: false, error: body.error?.message || "Failed to save Telegram routing." };
      }
      await loadAll();
      return { ok: true };
    } catch {
      return { ok: false, error: "Network error saving Telegram routing." };
    }
  }

  async function saveTelegramRouting() {
    setBusy("save-tg");
    setStatusMsg("");
    setErrorMsg("");
    setTgFeedback(null);
    try {
      const saved = await persistTelegramFields();
      if (!saved.ok) {
        const msg = saved.error || "Failed to save Telegram routing.";
        setErrorMsg(msg);
        setTgFeedback({ kind: "err", text: msg });
        return;
      }
      const msg = Boolean(settingsForm.telegramEnabled)
        ? "Telegram group routing saved and active for live orders."
        : "Telegram group IDs saved (enable Telegram Alerts checkbox to activate live delivery).";
      setStatusMsg(msg);
      setTgFeedback({ kind: "ok", text: msg });
    } finally {
      setBusy("");
    }
  }

  async function detectTelegramChats() {
    setBusy("detect-tg");
    setStatusMsg("");
    setErrorMsg("");
    setTgFeedback(null);
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/telegram/chats`);
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      const body = (await res.json().catch(() => ({}))) as {
        chats?: { chatId: string; title: string; type: string; lastSeenAt: string }[];
        error?: { message?: string };
      };
      if (!res.ok) {
        const msg = body.error?.message || "Failed to load detected Telegram groups.";
        setErrorMsg(msg);
        setTgFeedback({ kind: "err", text: msg });
        return;
      }
      const list = body.chats ?? [];
      setDetectedChats(list);
      const msg =
        list.length > 0
          ? `Found ${list.length} Telegram group${list.length === 1 ? "" : "s"}. Assign groups below, then click Save Routing or Save & Test Alerts.`
          : "No new Telegram groups detected since server start. Send /ping in each group where your bot is added, then click Detect Groups.";
      setStatusMsg(msg);
      setTgFeedback({ kind: list.length > 0 ? "ok" : "err", text: msg });
    } catch {
      const msg = "Network error detecting Telegram groups.";
      setErrorMsg(msg);
      setTgFeedback({ kind: "err", text: msg });
    } finally {
      setBusy("");
    }
  }

  async function testTelegramAlert() {
    setBusy("test-tg");
    setStatusMsg("");
    setErrorMsg("");
    setTgFeedback(null);
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/telegram/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: String(settingsForm.telegramChatId ?? "").trim(),
          kitchenChatId: String(settingsForm.telegramKitchenChatId ?? "").trim(),
          waiterChatId: String(settingsForm.telegramWaiterChatId ?? "").trim(),
        }),
      });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      const body = (await res.json().catch(() => ({}))) as {
        chatId?: string;
        testedChatIds?: string[];
        error?: { message?: string };
      };
      if (!res.ok) {
        const msg = body.error?.message || "Telegram test alert failed.";
        setErrorMsg(msg);
        setTgFeedback({ kind: "err", text: msg });
      } else {
        const targets = body.testedChatIds?.join(", ") || body.chatId;
        const saved = await persistTelegramFields();
        const msg = saved.ok
          ? Boolean(settingsForm.telegramEnabled)
            ? `Test alert sent to ${targets} and saved active for live orders.`
            : `Test alert sent to ${targets} and saved (check "Enable Telegram Alerts" above to activate for live orders).`
          : `Test alert sent to ${targets}, but saving failed: ${saved.error}`;
        if (saved.ok) {
          setStatusMsg(msg);
          setTgFeedback({ kind: "ok", text: msg });
          playBellChime("action_ok", "admin");
        } else {
          setErrorMsg(msg);
          setTgFeedback({ kind: "err", text: msg });
        }
      }
    } catch {
      const msg = "Network error sending Telegram test alert.";
      setErrorMsg(msg);
      setTgFeedback({ kind: "err", text: msg });
    } finally {
      setBusy("");
    }
  }

  async function rotatePrintToken() {
    setBusy("print-tok");
    try {
      const res = await staffFetch(slug, `/api/r/${slug}/admin/print-token/rotate`, {
        method: "POST",
      });
      if (res.status === 401) {
        setAuthed(false);
        return;
      }
      if (res.ok) {
        const body = (await res.json()) as { printAgentToken: string };
        setNewPrintToken(body.printAgentToken);
        setStatusMsg("New print agent bearer token generated (copy now — shown once).");
      } else {
        setErrorMsg("Failed to rotate print agent token.");
      }
    } catch {
      setErrorMsg("Network error rotating print agent token.");
    } finally {
      setBusy("");
    }
  }

  async function logout() {
    await staffFetch(slug, `/api/r/${slug}/auth/logout`, { method: "POST" });
    setAuthed(false);
    setData(null);
  }

  const menuCategories = useMemo(() => {
    const items = data?.menu ?? [];
    const counts = new Map<string, number>();
    for (const m of items) {
      counts.set(m.category, (counts.get(m.category) ?? 0) + 1);
    }
    return [
      { name: "All", count: items.length },
      ...[...counts.entries()].map(([name, count]) => ({ name, count })),
    ];
  }, [data?.menu]);

  const filteredMenu = useMemo(() => {
    const items = data?.menu ?? [];
    const q = menuSearch.trim().toLowerCase();
    return items.filter((m) => {
      if (menuCategory !== "All" && m.category !== menuCategory) return false;
      if (q && !m.name.toLowerCase().includes(q) && !m.category.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [data?.menu, menuCategory, menuSearch]);

  if (!authed) {
    return (
      <InlinePinGate
        slug={slug}
        role="admin"
        title="Owner Admin Studio"
        subtitle="Enter admin PIN to manage menu, QR tent cards, payments, and analytics."
        onSuccess={() => setAuthed(true)}
      />
    );
  }

  const previewBrand = normalizeHexColor(String(settingsForm.brandColor ?? "#D97706"));
  const previewContrast = getContrastForeground(previewBrand);
  const webhookProvider =
    settingsForm.paymentProvider === "razorpay" || settingsForm.paymentProvider === "stripe"
      ? String(settingsForm.paymentProvider)
      : "razorpay";

  return (
    <div className="bg-hospitality-lounge min-h-dvh">
      <div className="no-print">
        <header className="sticky top-0 z-20 border-b border-[var(--border-subtle)] bg-[var(--bg-page)]/88 backdrop-blur-md">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="text-start">
              <h1 className="font-display text-xl font-semibold text-[var(--text-primary)]">
                {data?.venue.restaurantName || slug} — Admin Studio
              </h1>
              <p className="text-xs text-[var(--text-muted)]">
                Store: <span className="font-mono-tabular">{data?.venue.sheetId || "..."}</span>
                {data?.fromFallbackSnapshot && " (Fallback Snapshot Mode)"}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={toggleAdminSound}
                aria-label={soundEnabled && !soundMuted ? "Mute admin alerts" : "Enable loud admin alerts"}
                className={`press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border px-3 text-xs font-semibold ${
                  soundEnabled && !soundMuted
                    ? "border-[var(--status-ready)] bg-[var(--status-ready-bg)] text-[var(--status-ready)]"
                    : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                }`}
              >
                {soundEnabled && !soundMuted ? (
                  <>
                    <Volume2 className="h-4 w-4" strokeWidth={1.75} />
                    <span className="hidden sm:inline">Sound Active</span>
                  </>
                ) : (
                  <>
                    <VolumeX className="h-4 w-4" strokeWidth={1.75} />
                    <span className="hidden sm:inline">{soundMuted ? "Muted" : "Enable Chime"}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={testAdminBell}
                title="Test loud admin notification alert"
                aria-label="Test admin bell"
                className="press-feedback inline-flex min-h-[40px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--border-strong)]"
              >
                <BellRing className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.75} />
                <span className="hidden sm:inline">Test</span>
              </button>

              <button
                type="button"
                disabled={busy === "sync"}
                onClick={() => void syncSheetNow()}
                className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-3.5 text-xs font-semibold text-[var(--accent-contrast)]"
              >
                {busy === "sync" ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
                ) : (
                  <RefreshCw className="h-4 w-4" strokeWidth={1.75} />
                )}
                <span>Sync Sheet / Reload</span>
              </button>

              <button
                type="button"
                onClick={() => void logout()}
                aria-label="Sign out"
                className="touch-target press-feedback inline-flex items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5"
              >
                <LogOut className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </div>
          </div>

          <nav
            aria-label="Admin sections"
            className="mx-auto flex max-w-6xl gap-4 overflow-x-auto px-4"
          >
            {(
              [
                { id: "overview", label: "Overview & Analytics", Icon: BarChart3 },
                { id: "qr", label: "QR Studio", Icon: QrCode },
                { id: "menu", label: "Menu & Coupons", Icon: Utensils },
                { id: "settings", label: "Settings & Ops", Icon: Settings },
              ] as const
            ).map(({ id, label, Icon }) => {
              const active = tab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 border-b-2 px-1 text-sm font-medium ${
                    active
                      ? "border-[var(--accent)] font-semibold text-[var(--text-primary)]"
                      : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Icon className="h-4 w-4" strokeWidth={1.75} />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        </header>

        <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 text-start">
          {statusMsg && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-ready)] bg-[var(--status-ready-bg)] p-3 text-xs font-medium text-[var(--status-ready)]"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              <span>{statusMsg}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-xs font-medium text-[var(--status-danger)]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              <span>{errorMsg}</span>
            </div>
          )}

          {data && data.warnings.length > 0 && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--status-pending)] bg-[var(--status-pending-bg)] p-3 text-xs text-[var(--status-pending)]">
              <div className="flex items-center gap-2 font-semibold">
                <ShieldAlert className="h-4 w-4" strokeWidth={1.75} />
                <span>Sheet Health Warnings ({data.warnings.length})</span>
              </div>
              <ul className="mt-1.5 list-disc ps-5">
                {data.warnings.map((w, i) => (
                  <li key={i}>
                    {w.tab} row {w.row}: {w.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* TAB 1: OVERVIEW & ANALYTICS */}
          {tab === "overview" && data && (
            <PanelErrorBoundary panelName="Analytics Overview">
              <div className="space-y-8">
                {analytics && (
                  <section className="grid grid-cols-2 divide-y sm:grid-cols-5 sm:divide-x sm:divide-y-0 divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] py-4">
                    <div className="py-2 sm:pe-4">
                      <p className="text-xs uppercase tracking-wider text-[var(--text-muted)]">Orders</p>
                      <p className="font-mono-tabular mt-1 text-2xl font-semibold">
                        {analytics.orderCount}
                      </p>
                    </div>
                    <div className="py-2 sm:px-4">
                      <p className="text-xs uppercase tracking-wider text-[var(--text-muted)]">
                        Gross Revenue
                      </p>
                      <p className="font-mono-tabular mt-1 text-2xl font-semibold">
                        {data.venue.currencySymbol}
                        {analytics.grossRevenue.toFixed(2).replace(/\.00$/, "")}
                      </p>
                    </div>
                    <div className="py-2 sm:px-4">
                      <p className="text-xs uppercase tracking-wider text-[var(--text-muted)]">
                        Online vs Counter
                      </p>
                      <p className="font-mono-tabular mt-1 text-sm font-semibold">
                        {data.venue.currencySymbol}
                        {analytics.onlineRevenue.toFixed(2).replace(/\.00$/, "")} /{" "}
                        {data.venue.currencySymbol}
                        {analytics.counterRevenue.toFixed(2).replace(/\.00$/, "")}
                      </p>
                    </div>
                    <div className="py-2 sm:px-4">
                      <p className="text-xs uppercase tracking-wider text-[var(--text-muted)]">
                        Avg Waiter SLA
                      </p>
                      <p className="font-mono-tabular mt-1 text-2xl font-semibold">
                        {analytics.avgWaiterSlaSec}s
                      </p>
                    </div>
                    <div className="py-2 sm:ps-4">
                      <p className="text-xs uppercase tracking-wider text-[var(--text-muted)]">
                        Guest Rating
                      </p>
                      <p className="font-mono-tabular mt-1 text-2xl font-semibold">
                        {analytics.avgRating || "—"} ({analytics.feedbackCount})
                      </p>
                    </div>
                  </section>
                )}

                <section className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-5">
                  <div>
                    <h2 className="font-display text-lg font-semibold">Operations & Data Export</h2>
                    <p className="text-xs text-[var(--text-muted)]">
                      Pending Dead-Letter Queue jobs: {data.dlqCount}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={data.orders.length === 0}
                      onClick={exportOrdersCsv}
                      className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold disabled:opacity-45"
                    >
                      <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                      Export CSV
                    </button>
                    <button
                      type="button"
                      disabled={busy === "dlq"}
                      onClick={() => void retryDlq()}
                      className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold"
                    >
                      <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                      Replay DLQ ({data.dlqCount})
                    </button>
                    <button
                      type="button"
                      disabled={busy === "archive"}
                      onClick={() => void runArchive()}
                      className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold"
                    >
                      <Archive className="h-3.5 w-3.5" strokeWidth={1.75} />
                      Archive &gt;30d Records
                    </button>
                  </div>
                </section>

                {/* Top Dishes & Guest Feedback */}
                <section className="grid gap-8 border-b border-[var(--border-subtle)] pb-6 lg:grid-cols-2">
                  <div>
                    <h2 className="font-display text-lg font-semibold">Top Dishes</h2>
                    {!analytics || analytics.topDishes.length === 0 ? (
                      <p className="mt-2 text-sm text-[var(--text-muted)]">No order volume recorded yet.</p>
                    ) : (
                      <div className="mt-3 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                        {analytics.topDishes.map((d) => (
                          <div key={d.name} className="flex items-center justify-between px-4 py-2.5 text-sm">
                            <span className="font-medium">{d.name}</span>
                            <span className="font-mono-tabular text-xs text-[var(--text-secondary)]">
                              {d.qty} sold · {data.venue.currencySymbol}
                              {d.revenue.toFixed(2).replace(/\.00$/, "")}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <h2 className="font-display text-lg font-semibold">
                      Recent Guest Feedback ({data.feedback.length})
                    </h2>
                    {data.feedback.length === 0 ? (
                      <p className="mt-2 text-sm text-[var(--text-muted)]">No guest ratings submitted yet.</p>
                    ) : (
                      <div className="mt-3 divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                        {data.feedback.slice(0, 8).map((fb) => (
                          <div key={fb.feedbackId} className="px-4 py-2.5 text-sm">
                            <div className="flex items-center justify-between">
                              <span className="inline-flex items-center gap-1 font-mono-tabular text-xs font-semibold">
                                <Star className="h-3.5 w-3.5 fill-[var(--accent)] text-[var(--accent)]" strokeWidth={1.75} />
                                {fb.rating}/5 · {fb.tableId}
                              </span>
                              <span className="font-mono-tabular text-xs text-[var(--text-muted)]">
                                {fb.orderId}
                              </span>
                            </div>
                            {fb.comment && (
                              <p className="mt-1 text-xs text-[var(--text-secondary)]">{fb.comment}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>

                {/* Virtualized Order History Ledger */}
                <section>
                  <h2 className="font-display text-lg font-semibold">
                    Order History ({data.orders.length})
                  </h2>
                  {data.orders.length === 0 ? (
                    <p className="mt-2 text-sm text-[var(--text-muted)]">No orders recorded yet.</p>
                  ) : (
                    <div
                      ref={historyScrollRef}
                      className="mt-3 max-h-[380px] overflow-y-auto border-y border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    >
                      <div
                        style={{
                          height: `${orderVirtualizer.getTotalSize()}px`,
                          position: "relative",
                        }}
                      >
                        {orderVirtualizer.getVirtualItems().map((vRow) => {
                          const o = data.orders[vRow.index]!;
                          return (
                            <div
                              key={o.orderId}
                              style={{
                                position: "absolute",
                                top: 0,
                                left: 0,
                                width: "100%",
                                height: `${vRow.size}px`,
                                transform: `translateY(${vRow.start}px)`,
                              }}
                              className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] px-4 text-sm"
                            >
                              <div className="min-w-0 flex-1">
                                <span className="font-mono-tabular text-xs font-semibold text-[var(--text-muted)]">
                                  {o.orderId}
                                </span>{" "}
                                <span className="font-semibold">{o.tableLabel}</span>
                                {o.customerName && (
                                  <span className="text-xs text-[var(--text-secondary)]">
                                    {" "}· {o.customerName}
                                    {o.customerPhone ? ` (${o.customerPhone})` : ""}
                                  </span>
                                )}
                                <p className="truncate text-xs text-[var(--text-secondary)]">
                                  {o.itemsSummary}
                                </p>
                              </div>
                              <div className="shrink-0 text-end">
                                <div className="font-mono-tabular text-sm font-semibold">
                                  {data.venue.currencySymbol}
                                  {o.total.toFixed(2)}
                                </div>
                                <div className="text-xs uppercase text-[var(--text-muted)]">
                                  {o.status.replace("_", " ")} ·{" "}
                                  {o.paymentStatus === "unpaid" && o.paymentMethod === "upi"
                                    ? "verify upi"
                                    : o.paymentStatus}{" "}
                                  · {o.paymentMethod.replace("_", " ")}
                                  {o.paymentTxnId ? ` (${o.paymentTxnId})` : ""}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </section>
              </div>
            </PanelErrorBoundary>
          )}

          {/* TAB 2: QR STUDIO */}
          {tab === "qr" && data && (
            <PanelErrorBoundary panelName="QR Studio">
              <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                  <div>
                    <h2 className="font-display text-lg font-semibold">
                      Table & Room QR Tent Cards ({data.tables.length})
                    </h2>
                    <p className="text-xs text-[var(--text-muted)]">
                      Each QR is HMAC-signed. Rotate a single table if its card is compromised.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="press-feedback inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-xs font-semibold text-[var(--accent-contrast)]"
                  >
                    <Printer className="h-4 w-4" strokeWidth={1.75} />
                    <span>Print All QR Cards</span>
                  </button>
                </div>

                {/* Single Table Add + Batch Generator */}
                <div className="space-y-3 border-b border-[var(--border-subtle)] pb-5">
                  <div className="grid gap-3 sm:grid-cols-5">
                    <input
                      type="text"
                      value={newTableId}
                      onChange={(e) => setNewTableId(e.target.value)}
                      placeholder="ID (T05 or R301)"
                      className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <input
                      type="text"
                      value={newTableLabel}
                      onChange={(e) => setNewTableLabel(e.target.value)}
                      placeholder="Label (Table 5)"
                      className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <input
                      type="text"
                      value={newTableZone}
                      onChange={(e) => setNewTableZone(e.target.value)}
                      placeholder="Zone (Rooftop)"
                      className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <select
                      value={newTableType}
                      onChange={(e) => setNewTableType(e.target.value as "table" | "room")}
                      className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    >
                      <option value="table">Dining Table</option>
                      <option value="room">Hotel Room</option>
                    </select>
                    <button
                      type="button"
                      disabled={busy === "add-table"}
                      onClick={() => void addTable()}
                      className="press-feedback inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold hover:bg-[var(--bg-elevated)] disabled:opacity-50"
                    >
                      <Plus className="h-4 w-4" strokeWidth={1.75} />
                      <span>{busy === "add-table" ? "Adding..." : "Add Single QR"}</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold uppercase text-[var(--text-muted)]">Batch Create:</span>
                    <input
                      type="text"
                      aria-label="Batch prefix"
                      value={batchPrefix}
                      onChange={(e) => {
                        batchStartEditedRef.current = false;
                        setBatchPrefix(e.target.value);
                      }}
                      placeholder="Prefix T"
                      className="font-mono-tabular min-h-[44px] w-20 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2"
                    />
                    <input
                      type="number"
                      min="1"
                      aria-label="Batch start number"
                      value={batchStart}
                      onChange={(e) => {
                        batchStartEditedRef.current = true;
                        setBatchStart(e.target.value);
                      }}
                      placeholder="Start #"
                      className="font-mono-tabular min-h-[44px] w-20 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2"
                    />
                    <input
                      type="number"
                      min="1"
                      max="50"
                      aria-label="Batch count"
                      value={batchCount}
                      onChange={(e) => setBatchCount(e.target.value)}
                      placeholder="Count"
                      className="font-mono-tabular min-h-[44px] w-20 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2"
                    />
                    <input
                      type="text"
                      aria-label="Batch zone"
                      value={batchZone}
                      onChange={(e) => setBatchZone(e.target.value)}
                      placeholder="Zone"
                      className="min-h-[44px] w-32 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2"
                    />
                    <select
                      aria-label="Batch type"
                      value={batchType}
                      onChange={(e) => {
                        const nextType = e.target.value as "table" | "room";
                        batchStartEditedRef.current = false;
                        setBatchType(nextType);
                        if (nextType === "room" && (batchPrefix === "T" || !batchPrefix.trim())) {
                          setBatchPrefix("R");
                        } else if (nextType === "table" && (batchPrefix === "R" || !batchPrefix.trim())) {
                          setBatchPrefix("T");
                        }
                      }}
                      className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2"
                    >
                      <option value="table">Tables</option>
                      <option value="room">Rooms</option>
                    </select>
                    <button
                      type="button"
                      disabled={busy === "batch-tables"}
                      onClick={() => void batchGenerateTables()}
                      className="press-feedback inline-flex min-h-[44px] items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 font-semibold hover:bg-[var(--bg-elevated)] disabled:opacity-50"
                    >
                      {busy === "batch-tables" ? "Generating..." : "Generate Batch"}
                    </button>
                  </div>
                  {qrFeedback && (
                    <p
                      role={qrFeedback.kind === "err" ? "alert" : "status"}
                      className={`text-xs font-medium ${
                        qrFeedback.kind === "err"
                          ? "text-[var(--status-danger)]"
                          : "text-[var(--status-ready)]"
                      }`}
                    >
                      {qrFeedback.text}
                    </p>
                  )}
                </div>

                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {data.tables.map((t) => (
                    <div
                      key={t.tableId}
                      className="flex flex-col justify-between rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-base font-semibold">{t.label}</span>
                            {!t.active && (
                              <span className="rounded-[var(--radius-pill)] bg-[var(--status-danger-bg)] px-2 py-0.5 text-[10px] font-semibold uppercase text-[var(--status-danger)]">
                                Paused
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[var(--text-muted)]">
                            {t.tableId} · {t.zone} · {t.type.toUpperCase()} · v{t.qrVersion}
                          </div>
                        </div>
                        {qrImages[t.tableId] && (
                          <div className="rounded-[var(--radius-sm)] bg-white p-1.5">
                            <Image
                              src={qrImages[t.tableId]!}
                              alt={`QR for ${t.label}`}
                              width={84}
                              height={84}
                              unoptimized
                              className="h-20 w-20"
                            />
                          </div>
                        )}
                      </div>

                      <div className="mt-4 flex flex-wrap gap-1.5">
                        <a
                          href={t.qrUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-semibold"
                        >
                          <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
                          Open
                        </a>
                        {qrImages[t.tableId] && (
                          <a
                            href={qrImages[t.tableId]}
                            download={`${slug}-${t.tableId}-qr.png`}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-semibold"
                          >
                            <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                            PNG
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(t.qrUrl);
                            setStatusMsg(`Copied QR URL for ${t.label}`);
                          }}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-semibold"
                        >
                          <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                          Copy
                        </button>
                        <button
                          type="button"
                          disabled={busy === `tbl-${t.tableId}`}
                          onClick={() => void toggleTableActive(t.tableId)}
                          className="min-h-[36px] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-semibold"
                        >
                          {t.active ? "Pause" : "Enable"}
                        </button>
                        <button
                          type="button"
                          disabled={busy === `rot-${t.tableId}`}
                          onClick={() => void rotateTableQr(t.tableId)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-semibold text-[var(--accent)]"
                        >
                          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                          Rotate
                        </button>
                        <button
                          type="button"
                          disabled={busy === `del-tbl-${t.tableId}`}
                          onClick={() => void deleteTable(t.tableId)}
                          aria-label={`Remove ${t.label}`}
                          className="inline-flex min-h-[36px] items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 text-xs text-[var(--status-danger)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </PanelErrorBoundary>
          )}

          {/* TAB 3: MENU & COUPONS */}
          {tab === "menu" && data && (
            <PanelErrorBoundary panelName="Menu & Coupons">
              <div className="animate-enter space-y-8">
                <section className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                  <div>
                    <h2 className="font-display text-lg font-semibold">
                      Menu Items ({filteredMenu.length} / {data.menu.length})
                    </h2>
                    <p className="text-xs text-[var(--text-muted)]">
                      Add, edit dishes, configure portion/spice modifiers, and toggle live stock.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Filter admin menu by category"
                      value={menuCategory}
                      onChange={(e) => setMenuCategory(e.target.value)}
                      className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm font-medium text-[var(--text-primary)]"
                    >
                      {menuCategories.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name === "All" ? `All Categories (${c.count})` : `${c.name} (${c.count})`}
                        </option>
                      ))}
                    </select>
                    <input
                      type="search"
                      value={menuSearch}
                      onChange={(e) => setMenuSearch(e.target.value)}
                      placeholder="Filter dishes..."
                      aria-label="Search admin menu"
                      className="min-h-[44px] w-44 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => setEditingDish("new")}
                      className="press-feedback inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-xs font-semibold text-[var(--accent-contrast)]"
                    >
                      <Plus className="h-4 w-4" strokeWidth={1.75} />
                      <span>Add Dish</span>
                    </button>
                  </div>
                </section>

                <section className="border-b border-[var(--border-subtle)] pb-6">
                  {filteredMenu.length === 0 ? (
                    <p className="py-6 text-sm text-[var(--text-muted)]">
                      {data.menu.length === 0
                        ? "No dishes yet. Click Add Dish to build your menu."
                        : "No dishes match the selected category or search."}
                    </p>
                  ) : (
                    <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                      {filteredMenu.map((item) => (
                        <div
                          key={item.itemId}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold">{item.name}</span>
                              <span className="text-xs text-[var(--text-muted)]">
                                · {item.category} · {item.dietType}
                              </span>
                              {item.modifiers.length > 0 && (
                                <span className="text-xs text-[var(--text-muted)]">
                                  · {item.modifiers.length} modifier group(s)
                                </span>
                              )}
                            </div>
                            <div className="font-mono-tabular text-xs text-[var(--text-secondary)]">
                              {data.venue.currencySymbol}
                              {item.price}
                              {item.availabilityWindow ? ` · Hours: ${item.availabilityWindow}` : ""}
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={busy === `dish-${item.itemId}`}
                              onClick={() => void toggleDishAvailability(item.itemId)}
                              className={`press-feedback min-h-[38px] rounded-[var(--radius-pill)] border px-3 text-xs font-semibold ${
                                item.available
                                  ? "border-[var(--status-ready)] bg-[var(--status-ready-bg)] text-[var(--status-ready)]"
                                  : "border-[var(--status-danger)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                              }`}
                            >
                              {item.available ? "In Stock" : "Sold Out"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingDish(item)}
                              aria-label={`Edit ${item.name}`}
                              className="inline-flex min-h-[38px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-2.5 text-xs font-semibold"
                            >
                              <Pencil className="h-3.5 w-3.5" strokeWidth={1.75} />
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={busy === `del-dish-${item.itemId}`}
                              onClick={() => void deleteDish(item.itemId)}
                              aria-label={`Delete ${item.name}`}
                              className="inline-flex min-h-[38px] items-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 text-xs text-[var(--status-danger)]"
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="space-y-3">
                  <h2 className="font-display text-lg font-semibold">Promo Coupons</h2>
                  <div className="grid gap-3 sm:grid-cols-6">
                    <input
                      type="text"
                      value={newCouponCode}
                      onChange={(e) => setNewCouponCode(e.target.value.toUpperCase())}
                      placeholder="CODE"
                      className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm uppercase"
                    />
                    <select
                      value={newCouponType}
                      onChange={(e) => setNewCouponType(e.target.value as "percent" | "flat")}
                      className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    >
                      <option value="percent">% Off</option>
                      <option value="flat">Flat Off ({data.venue.currencySymbol})</option>
                    </select>
                    <input
                      type="number"
                      min="1"
                      value={newCouponValue}
                      onChange={(e) => setNewCouponValue(e.target.value)}
                      placeholder="Value"
                      className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <input
                      type="number"
                      min="0"
                      value={newCouponMinOrder}
                      onChange={(e) => setNewCouponMinOrder(e.target.value)}
                      placeholder="Min Order"
                      className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <input
                      type="date"
                      value={newCouponExpires}
                      onChange={(e) => setNewCouponExpires(e.target.value)}
                      className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <button
                      type="button"
                      disabled={busy === "add-coupon"}
                      onClick={() => void addCoupon()}
                      className="press-feedback inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 text-xs font-semibold"
                    >
                      <Plus className="h-4 w-4" strokeWidth={1.75} />
                      Add Coupon
                    </button>
                  </div>
                  {newCouponType === "percent" && (
                    <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                      <span>Max discount cap ({data.venue.currencySymbol}, 0 = unlimited):</span>
                      <input
                        type="number"
                        min="0"
                        value={newCouponMaxDiscount}
                        onChange={(e) => setNewCouponMaxDiscount(e.target.value)}
                        className="font-mono-tabular h-8 w-24 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs"
                      />
                    </div>
                  )}

                  {data.coupons.length > 0 && (
                    <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                      {data.coupons.map((c) => (
                        <div key={c.code} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                          <div>
                            <span className="font-mono-tabular font-semibold">{c.code}</span>{" "}
                            <span className="text-xs text-[var(--text-secondary)]">
                              ·{" "}
                              {c.discountType === "percent"
                                ? `${c.discountValue}% off${c.maxDiscount > 0 ? ` (max ${data.venue.currencySymbol}${c.maxDiscount})` : ""}`
                                : `${data.venue.currencySymbol}${c.discountValue} flat`}
                              {c.minOrderAmount > 0 ? ` · Min ${data.venue.currencySymbol}${c.minOrderAmount}` : ""}
                              {c.expiresAt ? ` · Exp ${c.expiresAt.slice(0, 10)}` : ""}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                void saveCouponsList(
                                  data.coupons.map((cp) =>
                                    cp.code === c.code ? { ...cp, active: !cp.active } : cp,
                                  ),
                                  `Updated ${c.code}.`,
                                )
                              }
                              className={`min-h-[34px] rounded-[var(--radius-pill)] border px-3 text-xs font-semibold ${
                                c.active
                                  ? "border-[var(--status-ready)] bg-[var(--status-ready-bg)] text-[var(--status-ready)]"
                                  : "border-[var(--border-subtle)] text-[var(--text-muted)]"
                              }`}
                            >
                              {c.active ? "Active" : "Paused"}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void saveCouponsList(
                                  data.coupons.filter((cp) => cp.code !== c.code),
                                  `Removed coupon ${c.code}.`,
                                )
                              }
                              aria-label={`Delete coupon ${c.code}`}
                              className="p-1.5 text-[var(--status-danger)]"
                            >
                              <Trash2 className="h-4 w-4" strokeWidth={1.75} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </PanelErrorBoundary>
          )}

          {/* TAB 4: SETTINGS & INTEGRATIONS */}
          {tab === "settings" && data && (
            <PanelErrorBoundary panelName="Settings">
              <div className="max-w-3xl space-y-8">
                <section className="space-y-4 border-b border-[var(--border-subtle)] pb-6">
                  <h2 className="font-display text-lg font-semibold">Venue, Tax & Operations</h2>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Venue Name
                      </label>
                      <input
                        type="text"
                        value={String(settingsForm.restaurantName ?? "")}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, restaurantName: e.target.value }))
                        }
                        className="mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Tagline
                      </label>
                      <input
                        type="text"
                        value={String(settingsForm.tagline ?? "")}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, tagline: e.target.value }))
                        }
                        className="mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Brand Accent Hex
                      </label>
                      <div className="mt-1 flex items-center gap-2">
                        <input
                          type="text"
                          value={String(settingsForm.brandColor ?? "")}
                          onChange={(e) =>
                            setSettingsForm((p) => ({ ...p, brandColor: e.target.value }))
                          }
                          className="font-mono-tabular min-h-[44px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                        />
                        <span
                          style={{ backgroundColor: previewBrand, color: previewContrast }}
                          className="inline-flex h-11 items-center rounded-[var(--radius-sm)] px-3 text-xs font-semibold"
                        >
                          Preview
                        </span>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Venue Logo URL
                      </label>
                      <div className="mt-1 flex items-center gap-2">
                        <input
                          type="text"
                          value={String(settingsForm.logoUrl ?? "")}
                          onChange={(e) =>
                            setSettingsForm((p) => ({ ...p, logoUrl: e.target.value }))
                          }
                          placeholder="/api/uploads/... or https://..."
                          className="min-h-[44px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                        />
                        <label className="press-feedback inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold">
                          <Upload className="h-4 w-4" strokeWidth={1.75} />
                          <span>Upload</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            className="sr-only"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) {
                                void uploadImageFile(f).then((u) => {
                                  if (u) setSettingsForm((p) => ({ ...p, logoUrl: u }));
                                });
                              }
                            }}
                          />
                        </label>
                      </div>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        GSTIN / Tax Registration
                      </label>
                      <input
                        type="text"
                        value={String(settingsForm.gstNumber ?? "")}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, gstNumber: e.target.value }))
                        }
                        className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Tax %
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        value={Number(settingsForm.taxPercent ?? 0)}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, taxPercent: Number(e.target.value) }))
                        }
                        className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Service Charge %
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        value={Number(settingsForm.serviceChargePercent ?? 0)}
                        onChange={(e) =>
                          setSettingsForm((p) => ({
                            ...p,
                            serviceChargePercent: Number(e.target.value),
                          }))
                        }
                        className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Currency Symbol / Code
                      </label>
                      <div className="mt-1 flex gap-2">
                        <input
                          type="text"
                          value={String(settingsForm.currencySymbol ?? "₹")}
                          onChange={(e) =>
                            setSettingsForm((p) => ({ ...p, currencySymbol: e.target.value }))
                          }
                          className="font-mono-tabular min-h-[44px] w-20 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                        />
                        <input
                          type="text"
                          value={String(settingsForm.currencyCode ?? "INR")}
                          onChange={(e) =>
                            setSettingsForm((p) => ({ ...p, currencyCode: e.target.value.toUpperCase() }))
                          }
                          className="font-mono-tabular min-h-[44px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Timezone
                      </label>
                      <input
                        type="text"
                        value={String(settingsForm.timezone ?? "Asia/Kolkata")}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, timezone: e.target.value }))
                        }
                        className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Waiter Cooldown (s)
                      </label>
                      <input
                        type="number"
                        value={Number(settingsForm.waiterCooldownSec ?? 60)}
                        onChange={(e) =>
                          setSettingsForm((p) => ({
                            ...p,
                            waiterCooldownSec: Number(e.target.value),
                          }))
                        }
                        className="font-mono-tabular mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-6 pt-2 text-sm font-medium">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={Boolean(settingsForm.isOpen)}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, isOpen: e.target.checked }))
                        }
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                      Accepting Orders
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={Boolean(settingsForm.roomServiceEnabled)}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, roomServiceEnabled: e.target.checked }))
                        }
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                      Hotel Room Service Active
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={Boolean(settingsForm.autoPrintKot)}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, autoPrintKot: e.target.checked }))
                        }
                        className="h-4 w-4 accent-[var(--accent)]"
                      />
                      Auto Emit KOT Print
                    </label>
                  </div>
                </section>

                <section className="space-y-4 border-b border-[var(--border-subtle)] pb-6">
                  <h2 className="font-display text-lg font-semibold">Payments & Messaging Channels</h2>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Payment Mode
                      </label>
                      <select
                        value={String(settingsForm.paymentMode ?? "both")}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, paymentMode: e.target.value }))
                        }
                        className="mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                      >
                        <option value="counter_only">Counter / Waiter Only</option>
                        <option value="online_only">Online Payment Only</option>
                        <option value="both">Both Counter & Online</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold uppercase text-[var(--text-secondary)]">
                        Payment Provider
                      </label>
                      <select
                        value={String(settingsForm.paymentProvider ?? "none")}
                        onChange={(e) =>
                          setSettingsForm((p) => ({ ...p, paymentProvider: e.target.value }))
                        }
                        className="mt-1 min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                      >
                        <option value="none">None</option>
                        <option value="upi_static">UPI Intent (QR + Deep Link)</option>
                        <option value="razorpay">Razorpay</option>
                        <option value="stripe">Stripe Checkout</option>
                      </select>
                    </div>
                    <input
                      type="text"
                      value={String(settingsForm.paymentKeyId ?? "")}
                      onChange={(e) =>
                        setSettingsForm((p) => ({ ...p, paymentKeyId: e.target.value }))
                      }
                      placeholder="Public Key ID (rzp_live_... or pk_live_...)"
                      className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <input
                      type="password"
                      value={String(settingsForm.paymentSecretPlain ?? "")}
                      onChange={(e) =>
                        setSettingsForm((p) => ({ ...p, paymentSecretPlain: e.target.value }))
                      }
                      placeholder={
                        data.venue.hasPaymentSecret
                          ? "API key secret stored (enter to replace)"
                          : "Gateway API Key Secret (rzp secret / sk_...)"
                      }
                      className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <input
                      type="password"
                      value={String(settingsForm.paymentWebhookSecretPlain ?? "")}
                      onChange={(e) =>
                        setSettingsForm((p) => ({
                          ...p,
                          paymentWebhookSecretPlain: e.target.value,
                        }))
                      }
                      placeholder={
                        data.venue.hasPaymentWebhookSecret
                          ? "Webhook signing secret stored (enter to replace)"
                          : "Webhook Signing Secret (whsec_... / Razorpay webhook secret)"
                      }
                      className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm sm:col-span-2"
                    />
                    <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3 sm:col-span-2">
                      <div className="space-y-1">
                        <span className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                          UPI Pre-Order Checkout (Shown Before Order Completion)
                        </span>
                        <p className="text-xs text-[var(--text-muted)]">
                          When UPI Address is set, guests automatically get a dynamic exact-amount QR (prefills rupees &amp; paise). Static uploaded QR photos act as an optional fallback.
                        </p>
                      </div>

                      <div className="grid gap-3 md:grid-cols-2">
                        <label className="grid gap-1.5">
                          <span className="text-xs font-medium text-[var(--text-secondary)]">
                            UPI Address (VPA)
                          </span>
                          <input
                            type="text"
                            value={String(settingsForm.upiVpa ?? "")}
                            onChange={(e) => {
                              const val = e.target.value;
                              setSettingsForm((p) => ({
                                ...p,
                                upiVpa: val,
                                ...(val.trim() && p.paymentMode === "counter_only"
                                  ? {
                                      paymentMode: "both",
                                      paymentProvider:
                                        p.paymentProvider === "none" ? "upi_static" : p.paymentProvider,
                                    }
                                  : {}),
                              }));
                            }}
                            placeholder="e.g. shreecafe@okaxis"
                            className="font-mono-tabular min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                          />
                        </label>

                        <div className="grid gap-1.5">
                          <span className="text-xs font-medium text-[var(--text-secondary)]">
                            Merchant UPI QR Image (Optional Upload / URL)
                          </span>
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              value={String(settingsForm.upiQrUrl ?? "")}
                              onChange={(e) => {
                                const val = e.target.value;
                                setSettingsForm((p) => ({
                                  ...p,
                                  upiQrUrl: val,
                                  ...(val.trim() && p.paymentMode === "counter_only"
                                    ? {
                                        paymentMode: "both",
                                        paymentProvider:
                                          p.paymentProvider === "none" ? "upi_static" : p.paymentProvider,
                                      }
                                    : {}),
                                }));
                              }}
                              placeholder="/api/uploads/... or https://..."
                              className="min-h-[44px] min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                            />
                            <label className="press-feedback inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-primary)]">
                              <Upload className="h-3.5 w-3.5" strokeWidth={1.75} />
                              <span>Upload QR</span>
                              <input
                                type="file"
                                accept="image/png,image/jpeg,image/webp"
                                className="sr-only"
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  if (!file) return;
                                  void uploadImageFile(file).then((url) => {
                                    if (!url) return;
                                    setSettingsForm((p) => ({
                                      ...p,
                                      upiQrUrl: url,
                                      ...(p.paymentMode === "counter_only"
                                        ? {
                                            paymentMode: "both",
                                            paymentProvider:
                                              p.paymentProvider === "none" ? "upi_static" : p.paymentProvider,
                                          }
                                        : {}),
                                    }));
                                  });
                                }}
                              />
                            </label>
                          </div>
                        </div>
                      </div>

                      {Boolean(String(settingsForm.upiQrUrl ?? "").trim()) && (
                        <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)]">
                          <Image
                            src={String(settingsForm.upiQrUrl)}
                            alt="Merchant UPI QR preview"
                            width={64}
                            height={64}
                            unoptimized
                            className="h-16 w-16 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-white object-contain p-1"
                          />
                          <span>Fallback photo QR uploaded (dynamic exact-amount QR from UPI Address is shown first when set).</span>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <label className="flex items-center gap-2 text-sm font-medium">
                          <input
                            type="checkbox"
                            checked={Boolean(settingsForm.payBeforeKitchen)}
                            onChange={(e) =>
                              setSettingsForm((p) => ({ ...p, payBeforeKitchen: e.target.checked }))
                            }
                            className="h-4 w-4 accent-[var(--accent)]"
                          />
                          Hold Unpaid Online Orders Out of Kitchen
                        </label>
                        <button
                          type="button"
                          disabled={busy === "settings"}
                          onClick={() => void saveSettings()}
                          className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-xs font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
                        >
                          <span>{busy === "settings" ? "Saving..." : "Save Payment Settings"}</span>
                        </button>
                      </div>
                      {String(settingsForm.paymentMode ?? "") === "counter_only" &&
                        Boolean(
                          String(settingsForm.upiVpa ?? "").trim() ||
                            String(settingsForm.upiQrUrl ?? "").trim(),
                        ) && (
                          <p className="text-xs font-medium text-[var(--status-pending)]">
                            Payment Mode is Counter Only — set to Both Counter &amp; Online or Online Only so guests see UPI checkout.
                          </p>
                        )}
                      {payFeedback && (
                        <div
                          role={payFeedback.kind === "err" ? "alert" : "status"}
                          className={
                            payFeedback.kind === "err"
                              ? "rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs font-medium text-[var(--status-danger)]"
                              : "rounded-[var(--radius-sm)] border border-[var(--status-ready)] bg-[var(--status-ready-bg)] px-3 py-2 text-xs font-medium text-[var(--status-ready)]"
                          }
                        >
                          {payFeedback.text}
                        </div>
                      )}
                    </div>
                    <div className="space-y-4 border-t border-[var(--border-subtle)] pt-4 sm:col-span-2">
                      <div className="space-y-1">
                        <span className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                          Telegram Multi-Group Routing
                        </span>
                        <p className="text-xs text-[var(--text-muted)]">
                          Primary group receives all alerts. Add optional Chef / Kitchen and Waiter / Billing groups so team alerts also deliver to their dedicated chats.
                        </p>
                      </div>

                      <div className="grid gap-4 md:grid-cols-3">
                        <label className="grid gap-1.5">
                          <span className="text-xs font-medium text-[var(--text-secondary)]">
                            Primary Staff Chat ID (All Alerts)
                          </span>
                          <input
                            type="text"
                            value={String(settingsForm.telegramChatId ?? "")}
                            onChange={(e) =>
                              setSettingsForm((p) => ({ ...p, telegramChatId: e.target.value }))
                            }
                            placeholder="e.g. -1001234567890"
                            className="font-mono-tabular min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                          />
                        </label>

                        <label className="grid gap-1.5">
                          <span className="text-xs font-medium text-[var(--text-secondary)]">
                            Kitchen / Chef Group ID (Optional)
                          </span>
                          <input
                            type="text"
                            value={String(settingsForm.telegramKitchenChatId ?? "")}
                            onChange={(e) =>
                              setSettingsForm((p) => ({
                                ...p,
                                telegramKitchenChatId: e.target.value,
                              }))
                            }
                            placeholder="Also sends New Orders to Chef"
                            className="font-mono-tabular min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                          />
                        </label>

                        <label className="grid gap-1.5">
                          <span className="text-xs font-medium text-[var(--text-secondary)]">
                            Waiter / Billing Group ID (Optional)
                          </span>
                          <input
                            type="text"
                            value={String(settingsForm.telegramWaiterChatId ?? "")}
                            onChange={(e) =>
                              setSettingsForm((p) => ({
                                ...p,
                                telegramWaiterChatId: e.target.value,
                              }))
                            }
                            placeholder="Also sends Calls, Ready & Bill Due"
                            className="font-mono-tabular min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                          />
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-2 text-sm font-medium">
                          <input
                            type="checkbox"
                            checked={Boolean(settingsForm.telegramEnabled)}
                            onChange={(e) =>
                              setSettingsForm((p) => ({ ...p, telegramEnabled: e.target.checked }))
                            }
                            className="h-4 w-4 accent-[var(--accent)]"
                          />
                          Enable Telegram Alerts
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busy === "detect-tg"}
                            onClick={() => void detectTelegramChats()}
                            className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-primary)] disabled:opacity-50"
                          >
                            <RefreshCw className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.75} />
                            <span>{busy === "detect-tg" ? "Checking..." : "Detect Groups"}</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy === "save-tg"}
                            onClick={() => void saveTelegramRouting()}
                            className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-primary)] disabled:opacity-50"
                          >
                            <span>{busy === "save-tg" ? "Saving..." : "Save Routing"}</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy === "test-tg"}
                            onClick={() => void testTelegramAlert()}
                            className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-3.5 text-xs font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
                          >
                            <Send className="h-3.5 w-3.5" strokeWidth={1.75} />
                            <span>{busy === "test-tg" ? "Testing & Saving..." : "Save & Test Alerts"}</span>
                          </button>
                        </div>
                      </div>

                      {data && (() => {
                        const savedPrimary = data.venue.telegramChatId?.trim() || "";
                        const savedKitchen = data.venue.telegramKitchenChatId?.trim() || "";
                        const savedWaiter = data.venue.telegramWaiterChatId?.trim() || "";
                        const kitchenTargets = [...new Set([savedKitchen, savedPrimary].filter(Boolean))];
                        const waiterTargets = [...new Set([savedWaiter, savedPrimary].filter(Boolean))];
                        const hasUnsavedTg =
                          String(settingsForm.telegramChatId ?? "").trim() !== savedPrimary ||
                          String(settingsForm.telegramKitchenChatId ?? "").trim() !== savedKitchen ||
                          String(settingsForm.telegramWaiterChatId ?? "").trim() !== savedWaiter ||
                          Boolean(settingsForm.telegramEnabled) !== Boolean(data.venue.telegramEnabled);

                        return (
                          <div className="space-y-2 text-xs">
                            <p className={hasUnsavedTg ? "font-medium text-[var(--status-pending)]" : "text-[var(--text-muted)]"}>
                              {hasUnsavedTg
                                ? "Unsaved changes — click Save Routing or Save & Test Alerts to apply for live orders."
                                : `Active live routing: Chef Orders → ${kitchenTargets.join(" & ") || "none"} · Waiter & Billing → ${waiterTargets.join(" & ") || "none"}`}
                            </p>
                            {tgFeedback && (
                              <div
                                role={tgFeedback.kind === "err" ? "alert" : "status"}
                                className={
                                  tgFeedback.kind === "err"
                                    ? "rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] px-3 py-2 font-medium text-[var(--status-danger)]"
                                    : "rounded-[var(--radius-sm)] border border-[var(--status-ready)] bg-[var(--status-ready-bg)] px-3 py-2 font-medium text-[var(--status-ready)]"
                                }
                              >
                                {tgFeedback.text}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {detectedChats.length > 0 && (
                        <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] pt-1">
                          {detectedChats.map((chat) => (
                            <div
                              key={chat.chatId}
                              className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <span className="font-semibold text-[var(--text-primary)]">
                                  {chat.title}
                                </span>{" "}
                                <span className="font-mono-tabular text-[var(--text-muted)]">
                                  ({chat.chatId})
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSettingsForm((p) => ({ ...p, telegramChatId: chat.chatId }))
                                  }
                                  className="min-h-[32px] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                                >
                                  Set Primary
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSettingsForm((p) => ({
                                      ...p,
                                      telegramKitchenChatId: chat.chatId,
                                    }))
                                  }
                                  className="min-h-[32px] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                                >
                                  Set Kitchen
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSettingsForm((p) => ({
                                      ...p,
                                      telegramWaiterChatId: chat.chatId,
                                    }))
                                  }
                                  className="min-h-[32px] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                                >
                                  Set Waiter
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {originBase && (
                    <div className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--text-primary)]">
                          Webhook Endpoints & Telegram Bot Setup
                        </span>
                        <span className="text-[var(--text-muted)]">
                          See <code className="font-mono-tabular">docs/TELEGRAM_SETUP.md</code> for @BotFather steps
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <code className="font-mono-tabular text-[var(--text-secondary)] break-all">
                          Payment: {originBase}/api/webhooks/payments/{webhookProvider}/{slug}
                        </code>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <code className="font-mono-tabular text-[var(--text-secondary)] break-all">
                          Telegram: {originBase}/api/webhooks/telegram
                        </code>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(`${originBase}/api/webhooks/telegram`);
                            setStatusMsg("Copied Telegram webhook URL.");
                          }}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2.5 text-xs font-semibold text-[var(--text-primary)]"
                        >
                          <Copy className="h-3 w-3" strokeWidth={1.75} />
                          Copy Telegram URL
                        </button>
                      </div>
                      <p className="text-[var(--text-muted)]">
                        1) Create bot via @BotFather and set <code className="font-mono-tabular">TELEGRAM_BOT_TOKEN</code> &amp;{" "}
                        <code className="font-mono-tabular">TELEGRAM_WEBHOOK_SECRET</code> in <code className="font-mono-tabular">.env</code>.{" "}
                        2) Add bot to your group(s), send <code className="font-mono-tabular">/ping</code> in each group, and click Detect Groups or paste the negative Chat IDs above.{" "}
                        3) Click Save &amp; Test Alerts to verify delivery and make routing active for live orders.
                      </p>
                    </div>
                  )}
                </section>

                <section className="space-y-4 border-b border-[var(--border-subtle)] pb-6">
                  <h2 className="font-display text-lg font-semibold">Rotate Console Security PINs</h2>
                  <p className="text-xs text-[var(--text-muted)]">
                    Leave blank to keep existing PINs. Enter 4–8 digits to update.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <input
                      type="password"
                      inputMode="numeric"
                      value={String(settingsForm.staffPin ?? "")}
                      onChange={(e) => setSettingsForm((p) => ({ ...p, staffPin: e.target.value }))}
                      placeholder="New Waiter PIN"
                      className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <input
                      type="password"
                      inputMode="numeric"
                      value={String(settingsForm.kitchenPin ?? "")}
                      onChange={(e) => setSettingsForm((p) => ({ ...p, kitchenPin: e.target.value }))}
                      placeholder="New Kitchen PIN"
                      className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                    <input
                      type="password"
                      inputMode="numeric"
                      value={String(settingsForm.adminPin ?? "")}
                      onChange={(e) => setSettingsForm((p) => ({ ...p, adminPin: e.target.value }))}
                      placeholder="New Admin PIN"
                      className="font-mono-tabular min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={busy === "settings"}
                    onClick={() => void saveSettings()}
                    className="press-feedback inline-flex min-h-[48px] items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-6 text-sm font-semibold text-[var(--accent-contrast)]"
                  >
                    {busy === "settings" ? "Saving..." : "Save All Settings"}
                  </button>
                </section>

                <section className="space-y-3">
                  <h2 className="font-display text-lg font-semibold">Thermal Print Agent Token</h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Generate a scoped bearer token for{" "}
                    <code className="font-mono-tabular">scripts/print-agent.ts</code> so USB/LAN
                    printers receive automatic KOT tickets without sharing staff PINs.
                  </p>
                  <button
                    type="button"
                    disabled={busy === "print-tok"}
                    onClick={() => void rotatePrintToken()}
                    className="press-feedback inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 text-xs font-semibold"
                  >
                    <KeyRound className="h-4 w-4" strokeWidth={1.75} />
                    Rotate Print Agent Token
                  </button>
                  {newPrintToken && (
                    <div className="rounded-[var(--radius-sm)] border border-[var(--status-ready)] bg-[var(--status-ready-bg)] p-3 font-mono-tabular text-xs break-all">
                      PRINT_AGENT_TOKEN={newPrintToken}
                    </div>
                  )}
                </section>
              </div>
            </PanelErrorBoundary>
          )}
        </main>
      </div>

      {editingDish && data && (
        <DishEditorModal
          dish={editingDish === "new" ? null : editingDish}
          currencySymbol={data.venue.currencySymbol}
          existingCategories={[
            ...new Set(data.menu.map((item) => item.category.trim()).filter(Boolean)),
          ]}
          onUploadImage={uploadImageFile}
          onSave={saveEditedDish}
          onClose={() => setEditingDish(null)}
        />
      )}

      {/* Printable 2-Up QR Tent Cards */}
      {data && (
        <div className="print-only qr-print-sheet">
          {data.tables
            .filter((t) => t.active)
            .map((t) => (
              <div key={t.tableId} className="qr-tent-card text-center">
                <div style={{ fontWeight: 700, fontSize: "16px" }}>{data.venue.restaurantName}</div>
                <div style={{ fontSize: "13px", marginTop: "4px" }}>
                  {t.label} · {t.zone}
                </div>
                {qrImages[t.tableId] && (
                  <Image
                    src={qrImages[t.tableId]!}
                    alt={t.label}
                    width={160}
                    height={160}
                    unoptimized
                    style={{ width: "160px", height: "160px", margin: "10px auto" }}
                  />
                )}
                <div style={{ fontSize: "11px" }}>Scan to view menu, order, or call staff</div>
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
