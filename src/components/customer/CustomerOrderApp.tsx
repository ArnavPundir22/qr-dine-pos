"use client";

import {
  AlertCircle,
  ArrowLeft,
  Bell,
  CheckCircle2,
  ChefHat,
  ChevronRight,
  Clock,
  Copy,
  Globe,
  LayoutGrid,
  ListFilter,
  Loader2,
  Menu,
  Minus,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  Smartphone,
  Utensils,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import Image from "next/image";
import QRCode from "qrcode";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { DietBadge } from "@/components/DietBadge";
import { PanelErrorBoundary } from "@/components/ErrorBoundary";
import {
  bindAutoAudioUnlock,
  playBellChime,
  setAudioMuted,
  unlockShiftAudio,
} from "@/lib/client/api";
import { resolveCategoryVisual } from "@/lib/domain/category-visuals";
import {
  getAccessibleBrandTextColor,
  getContrastForeground,
  normalizeHexColor,
} from "@/lib/domain/contrast";
import type { DietType } from "@/lib/domain/schemas";
import { DishModifierModal } from "./DishModifierModal";
import { OrderTrackerModal } from "./OrderTrackerModal";
import { MenuGridSkeletonShow, PosLoadingStage } from "./PosLoadingStage";
import { PosOrderTicketDock } from "./PosOrderTicketDock";
import { ProgressiveFoodImage } from "./ProgressiveFoodImage";
import {
  resolveActiveCategoryForReload,
  type BootstrapMenuItem,
  type BootstrapPayload,
  type CartEntry,
  type SavedOrderRef,
} from "./types";
import { WaiterCallDrawer } from "./WaiterCallDrawer";

interface CustomerOrderAppProps {
  slug: string;
  tableId: string;
  sig: string;
  initialData: BootstrapPayload | null;
  initialError?: string;
}

type OrderToastState = {
  id: string;
  orderId: string;
  title: string;
  detail: string;
  tone: "info" | "ready" | "paid" | "danger";
};

type ExitingGhost = {
  id: string;
  title: string;
  subtitle: string;
  imageUrl: string;
  priceLabel: string;
  top: number;
  left: number;
  width: number;
  height: number;
  delayMs: number;
};

const CATEGORIES_VIEW = "CATEGORIES";
const ALL_DISHES_VIEW = "ALL";

function describeOrderTransition(
  orderId: string,
  prev: { status: string; paymentStatus: string },
  next: { status: string; paymentStatus: string },
): Omit<OrderToastState, "id"> | null {
  const shortId = orderId.slice(-8);
  if (prev.paymentStatus !== "paid" && next.paymentStatus === "paid") {
    if (prev.status === "awaiting_payment" && next.status === "pending") {
      return {
        orderId,
        title: "Payment Verified & Sent to Kitchen",
        detail: `Order ${shortId} is now queued with the kitchen.`,
        tone: "paid",
      };
    }
    return {
      orderId,
      title: "Payment Confirmed",
      detail: `Payment verified for Order ${shortId}.`,
      tone: "paid",
    };
  }
  if (prev.status === next.status) return null;
  switch (next.status) {
    case "pending":
      return {
        orderId,
        title: "Order Accepted by Kitchen",
        detail: `Order ${shortId} is queued for preparation.`,
        tone: "info",
      };
    case "preparing":
      return {
        orderId,
        title: "Kitchen Started Preparing",
        detail: `Chef started cooking Order ${shortId}.`,
        tone: "info",
      };
    case "ready":
      return {
        orderId,
        title: "Food Is Ready",
        detail: `Order ${shortId} is ready and will be served shortly.`,
        tone: "ready",
      };
    case "served":
      return {
        orderId,
        title: "Order Served",
        detail: `Order ${shortId} has been served. Enjoy your meal.`,
        tone: "ready",
      };
    case "cancelled":
      return {
        orderId,
        title: "Order Cancelled",
        detail: `Order ${shortId} was cancelled. Ask staff if you need assistance.`,
        tone: "danger",
      };
    default:
      return null;
  }
}

function formatShortStatusLabel(status?: string): string {
  switch (status) {
    case "awaiting_payment":
      return "Pay Pending";
    case "pending":
      return "Queued";
    case "preparing":
      return "Preparing";
    case "ready":
      return "Ready";
    case "served":
      return "Served";
    case "cancelled":
      return "Cancelled";
    default:
      return "";
  }
}

export function CustomerOrderApp({
  slug,
  tableId,
  sig,
  initialData,
  initialError,
}: CustomerOrderAppProps) {
  const [data, setData] = useState<BootstrapPayload | null>(initialData);
  const [loadError, setLoadError] = useState(initialError || "");
  const [loadingMenu, setLoadingMenu] = useState(false);
  const [introStage, setIntroStage] = useState<"landing" | "skeleton" | "ready">(() =>
    initialData ? "landing" : "ready",
  );

  const [locale, setLocale] = useState(initialData?.venue.activeLocale || "en");
  const [searchQuery, setSearchQuery] = useState("");
  const [dietFilter, setDietFilter] = useState<"all" | DietType>("all");
  const [activeCategory, setActiveCategory] = useState<string>(CATEGORIES_VIEW);
  const [exitingGhosts, setExitingGhosts] = useState<ExitingGhost[]>([]);
  const [filterAnimSeq, setFilterAnimSeq] = useState(0);

  const [cart, setCart] = useState<CartEntry[]>([]);
  const [savedOrders, setSavedOrders] = useState<SavedOrderRef[]>([]);

  const [modifierDish, setModifierDish] = useState<BootstrapMenuItem | null>(null);
  const [showCart, setShowCart] = useState(false);
  const [showWaiter, setShowWaiter] = useState(false);
  const [showMobileSidebar, setShowMobileSidebar] = useState(false);
  const [showTrackerId, setShowTrackerId] = useState<string | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const prevRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [liveOrderStates, setLiveOrderStates] = useState<
    Record<string, { status: string; paymentStatus: string }>
  >({});
  const [orderToast, setOrderToast] = useState<OrderToastState | null>(null);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | "unsupported">(
    "unsupported",
  );
  const [soundActive, setSoundActive] = useState(false);
  const [soundMuted, setSoundMuted] = useState(false);
  const lastNotifiedRef = useRef<Record<string, { status: string; paymentStatus: string }>>({});
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Checkout state
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [orderNote, setOrderNote] = useState("");
  const [couponCode, setCouponCode] = useState("");
  const [paymentPref, setPaymentPref] = useState<"counter" | "online">(() => {
    const v = initialData?.venue;
    if (!v) return "counter";
    const hasPayOpt =
      v.paymentProvider !== "none" ||
      Boolean(v.upiVpa?.trim() || v.upiQrUrl?.trim());
    if (v.paymentMode === "online_only" && hasPayOpt) return "online";
    const hasUpi = Boolean(v.upiVpa?.trim() || v.upiQrUrl?.trim());
    if (
      v.paymentMode === "both" &&
      hasUpi &&
      (v.paymentProvider === "upi_static" || v.paymentProvider === "none")
    ) {
      return "online";
    }
    return "counter";
  });
  const [upiRef, setUpiRef] = useState("");
  const [upiPaidConfirmed, setUpiPaidConfirmed] = useState(false);
  const [upiCopied, setUpiCopied] = useState(false);
  const [preOrderUpiQr, setPreOrderUpiQr] = useState("");
  const [preOrderQrMode, setPreOrderQrMode] = useState<"dynamic" | "static" | "both">("dynamic");
  const [brokenStaticQrUrl, setBrokenStaticQrUrl] = useState("");
  const [checkoutPending, setCheckoutPending] = useState(false);
  const [checkoutError, setCheckoutError] = useState("");
  const [priceChangedNotice, setPriceChangedNotice] = useState(false);
  const [unavailableIds, setUnavailableIds] = useState<string[]>([]);
  const [checkoutIdemKey, setCheckoutIdemKey] = useState(() => crypto.randomUUID());
  const [appliedCoupon, setAppliedCoupon] = useState<{
    code: string;
    discountAmount: number;
  } | null>(null);
  const [couponFeedback, setCouponFeedback] = useState("");
  const [couponBusy, setCouponBusy] = useState(false);

  const [paymentPrompt, setPaymentPrompt] = useState<{
    provider: "razorpay" | "stripe" | "upi_static";
    orderId: string;
    total: number;
    amountMinor: number;
    currencyCode: string;
    intentId: string;
    upiUri?: string;
    upiVpa?: string;
    upiQrDataUrl?: string;
    publicKeyId?: string;
    checkoutUrl?: string;
  } | null>(null);
  const [gatewayRetry, setGatewayRetry] = useState<{
    orderRef: SavedOrderRef;
    provider: "razorpay" | "stripe" | "upi_static";
    idemKey: string;
    errorMessage: string;
  } | null>(null);
  const [gatewayRetryBusy, setGatewayRetryBusy] = useState(false);

  const cartStorageKey = `qrdine:cart:${slug}:${tableId}`;
  const ordersStorageKey = `qrdine:orders:${slug}:${tableId}`;

  // Play crisp interactive terminal entrance + sliding skeleton show on QR arrival
  useEffect(() => {
    if (!initialData) {
      setIntroStage("ready");
      return;
    }
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      setIntroStage("ready");
      return;
    }
    const t1 = setTimeout(() => {
      setIntroStage((cur) => (cur === "landing" ? "skeleton" : cur));
    }, 260);
    const t2 = setTimeout(() => {
      setIntroStage("ready");
    }, 640);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [initialData]);

  // Hydrate cart, table-scoped saved orders (pruning stale/completed previous sittings), and scroll state
  useEffect(() => {
    let active = true;
    try {
      const rawCart = localStorage.getItem(cartStorageKey);
      if (rawCart) setCart(JSON.parse(rawCart) as CartEntry[]);
      const rawGuest = localStorage.getItem(`qrdine:guest:${slug}`);
      if (rawGuest) {
        const guest = JSON.parse(rawGuest) as { name?: string; phone?: string };
        if (guest.name) setCustomerName(guest.name);
        if (guest.phone) setCustomerPhone(guest.phone);
      }
      // Remove legacy unscoped key so orders from other tables never bleed across tables
      localStorage.removeItem(`qrdine:orders:${slug}`);

      const rawOrders = localStorage.getItem(ordersStorageKey);
      if (rawOrders) {
        const sixHoursAgo = Date.now() - 6 * 3600 * 1000;
        const parsed = (JSON.parse(rawOrders) as SavedOrderRef[]).filter(
          (o) =>
            o.tableId === tableId &&
            (Number.isNaN(Date.parse(o.createdAt)) || Date.parse(o.createdAt) >= sixHoursAgo),
        );
        setSavedOrders(parsed);
        if (parsed.length > 0) {
          void Promise.all(
            parsed.map(async (ref) => {
              try {
                const res = await fetch(
                  `/api/r/${slug}/orders/${encodeURIComponent(ref.orderId)}?token=${encodeURIComponent(ref.trackerToken)}`,
                );
                if (!res.ok) return null;
                const d = (await res.json()) as { status?: string; paymentStatus?: string };
                if (d.status === "cancelled" || (d.status === "served" && d.paymentStatus === "paid")) {
                  return null;
                }
                if (d.status && d.paymentStatus && !lastNotifiedRef.current[ref.orderId]) {
                  const snap = { status: d.status, paymentStatus: d.paymentStatus };
                  lastNotifiedRef.current[ref.orderId] = snap;
                  if (active) {
                    setLiveOrderStates((prev) => ({ ...prev, [ref.orderId]: snap }));
                  }
                }
                return ref;
              } catch {
                return ref;
              }
            }),
          ).then((checked) => {
            if (!active) return;
            const remaining = checked.filter((x): x is SavedOrderRef => Boolean(x));
            setSavedOrders(remaining);
            try {
              localStorage.setItem(ordersStorageKey, JSON.stringify(remaining));
            } catch {
              // Ignore
            }
          });
        }
      }
      const sp = new URLSearchParams(window.location.search);
      const openOrder = sp.get("openOrder");
      if (openOrder) setShowTrackerId(openOrder);
    } catch {
      // Ignore storage parsing errors
    }
    return () => {
      active = false;
    };
  }, [cartStorageKey, ordersStorageKey, slug, tableId]);

  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      setNotifPermission(Notification.permission);
    }
    const unbindAudio = bindAutoAudioUnlock("customer", (active, muted) => {
      setSoundActive(active);
      setSoundMuted(muted);
    });
    return () => {
      unbindAudio();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
    };
  }, []);

  const toggleCustomerSound = useCallback(() => {
    if (soundActive && !soundMuted) {
      setAudioMuted(true, "customer");
      setSoundMuted(true);
      setSoundActive(false);
      return;
    }
    setAudioMuted(false, "customer");
    const ok = unlockShiftAudio();
    setSoundMuted(false);
    setSoundActive(ok);
    playBellChime("user_ready", "customer");
    const id = `__sound__-${Date.now()}`;
    setOrderToast({
      id,
      orderId: "__sound__",
      title: "Loud Order Alerts Active",
      detail: "You will hear a celebratory chime as soon as your food is ready.",
      tone: "ready",
    });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(
      () => setOrderToast((cur) => (cur?.id === id ? null : cur)),
      5000,
    );
  }, [soundActive, soundMuted]);

  const enablePhoneAlerts = useCallback(async () => {
    unlockShiftAudio();
    if (typeof window === "undefined" || !("Notification" in window)) return;
    try {
      const perm = await Notification.requestPermission();
      setNotifPermission(perm);
    } catch {
      // Ignore browser permission errors
    }
  }, []);

  const venueDisplayName = data?.venue.name || "";

  const handleLiveOrderUpdate = useCallback(
    (orderId: string, nextStatus: string, nextPaymentStatus: string) => {
      const next = { status: nextStatus, paymentStatus: nextPaymentStatus };
      const prev = lastNotifiedRef.current[orderId];
      lastNotifiedRef.current[orderId] = next;
      setLiveOrderStates((cur) => {
        const existing = cur[orderId];
        if (existing && existing.status === nextStatus && existing.paymentStatus === nextPaymentStatus) {
          return cur;
        }
        return { ...cur, [orderId]: next };
      });
      if (!prev) return;

      const msg = describeOrderTransition(orderId, prev, next);
      if (!msg) return;

      const id = `${orderId}-${nextStatus}-${nextPaymentStatus}-${Date.now()}`;
      setOrderToast({ id, ...msg });
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(
        () => setOrderToast((cur) => (cur?.id === id ? null : cur)),
        msg.tone === "ready" || msg.tone === "danger" ? 20000 : 12000,
      );

      const guestSound =
        msg.tone === "ready"
          ? "user_ready"
          : msg.tone === "paid"
            ? "user_paid"
            : msg.tone === "danger"
              ? "user_alert"
              : nextStatus === "preparing"
                ? "user_preparing"
                : "user_order_placed";
      playBellChime(guestSound, "customer");
      if (typeof navigator !== "undefined" && "vibrate" in navigator) {
        try {
          navigator.vibrate?.(msg.tone === "ready" ? [180, 90, 180, 90, 220] : 100);
        } catch {
          // Ignore vibrate errors
        }
      }
      if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
        try {
          new Notification(venueDisplayName ? `${venueDisplayName} · ${msg.title}` : msg.title, {
            body: msg.detail,
            tag: `order-${orderId}`,
          });
        } catch {
          // Ignore OS notification errors
        }
      }
    },
    [venueDisplayName],
  );

  // Keep live SSE listeners open for active saved orders even when Order Tracker modal is closed
  useEffect(() => {
    const activeOrders = savedOrders.slice(0, 3);
    if (activeOrders.length === 0) return;

    const sources: EventSource[] = [];
    const syncOrder = async (ref: SavedOrderRef) => {
      try {
        const res = await fetch(
          `/api/r/${slug}/orders/${encodeURIComponent(ref.orderId)}?token=${encodeURIComponent(ref.trackerToken)}`,
        );
        if (!res.ok) return;
        const d = (await res.json()) as { status?: string; paymentStatus?: string };
        if (d.status && d.paymentStatus) {
          handleLiveOrderUpdate(ref.orderId, d.status, d.paymentStatus);
        }
      } catch {
        // Ignore transient sync failure
      }
    };

    for (const ref of activeOrders) {
      const es = new EventSource(
        `/api/r/${slug}/orders/stream?orderId=${encodeURIComponent(ref.orderId)}&token=${encodeURIComponent(ref.trackerToken)}`,
      );
      const onPatch = (e: MessageEvent) => {
        try {
          const patch = JSON.parse(e.data) as {
            orderId?: string;
            status?: string;
            paymentStatus?: string;
          };
          if (patch.status && patch.paymentStatus) {
            handleLiveOrderUpdate(patch.orderId || ref.orderId, patch.status, patch.paymentStatus);
          }
        } catch {
          // Ignore malformed SSE payload
        }
      };
      es.addEventListener("snapshot", onPatch);
      es.addEventListener("order.updated", onPatch);
      es.addEventListener("order.paid", onPatch);
      es.onopen = () => {
        void syncOrder(ref);
      };
      sources.push(es);
    }

    const onVisible = () => {
      if (document.visibilityState === "visible") {
        for (const ref of activeOrders) void syncOrder(ref);
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      for (const es of sources) es.close();
    };
  }, [handleLiveOrderUpdate, savedOrders, slug]);

  useEffect(() => {
    try {
      localStorage.setItem(cartStorageKey, JSON.stringify(cart));
    } catch {
      // Ignore quota errors
    }
  }, [cart, cartStorageKey]);

  const lastBootstrapSyncRef = useRef(0);
  const latestVenueRef = useRef(initialData?.venue ?? null);
  const menuRef = useRef(initialData?.menu ?? []);
  const activeCategoryRef = useRef(activeCategory);
  activeCategoryRef.current = activeCategory;
  const reloadBootstrap = useCallback(
    async (targetLocale = locale, silent = false) => {
      if (!silent) {
        setLoadingMenu(true);
        setLoadError("");
      }
      try {
        const res = await fetch(
          `/api/r/${slug}/bootstrap?tableId=${encodeURIComponent(tableId)}&sig=${encodeURIComponent(sig)}&locale=${encodeURIComponent(targetLocale)}`,
          { cache: "no-store" },
        );
        if (!res.ok) {
          if (!silent) {
            const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
            setLoadError(body.error?.message || "Failed to load menu.");
          }
          return;
        }
        const next = (await res.json()) as BootstrapPayload;
        lastBootstrapSyncRef.current = Date.now();
        const prev = latestVenueRef.current;
        latestVenueRef.current = next.venue;
        const prevMenu = menuRef.current;
        menuRef.current = next.menu;
        const prevHasUpi = Boolean(prev?.upiVpa?.trim() || prev?.upiQrUrl?.trim());
        const nextHasUpi = Boolean(next.venue.upiVpa?.trim() || next.venue.upiQrUrl?.trim());
        const prevCounterOnly = !prev || prev.paymentMode === "counter_only";

        setData(next);
        setLocale(next.venue.activeLocale);

        // Re-map activeCategory to its newly translated label (or reset cleanly) when language/menu changes
        const resolvedCat = resolveActiveCategoryForReload({
          currentCategory: activeCategoryRef.current,
          prevMenu,
          nextMenu: next.menu,
          categoriesView: CATEGORIES_VIEW,
          allDishesView: ALL_DISHES_VIEW,
        });
        if (resolvedCat !== activeCategoryRef.current) {
          setActiveCategory(resolvedCat);
        }
        if (
          next.venue.paymentMode === "online_only" ||
          ((prevCounterOnly || !prevHasUpi) &&
            next.venue.paymentMode === "both" &&
            nextHasUpi &&
            (next.venue.paymentProvider === "upi_static" || next.venue.paymentProvider === "none"))
        ) {
          setPaymentPref("online");
        } else if (next.venue.paymentMode === "counter_only") {
          setPaymentPref("counter");
        }
      } catch {
        if (!silent) setLoadError("Network error while loading menu. Tap Retry.");
      } finally {
        if (!silent) setLoadingMenu(false);
      }
    },
    [locale, sig, slug, tableId],
  );

  useEffect(() => {
    if (showCart) {
      void reloadBootstrap(locale, true);
    }
  }, [locale, reloadBootstrap, showCart]);

  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - lastBootstrapSyncRef.current > 5000) {
        void reloadBootstrap(locale, true);
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [locale, reloadBootstrap]);

  const brandHex = normalizeHexColor(data?.venue.brandColor);
  const brandContrast = getContrastForeground(brandHex);
  const accessibleLinkColor = getAccessibleBrandTextColor(brandHex);

  const dynamicBrandVars = {
    "--accent": brandHex,
    "--accent-contrast": brandContrast,
  } as CSSProperties;

  const categories = useMemo(() => {
    if (!data) return [];
    const set = new Set<string>();
    for (const item of data.menu) set.add(item.category);
    return Array.from(set);
  }, [data]);

  const categoryInfos = useMemo(() => {
    if (!data) return [];
    const grouped = new Map<string, BootstrapMenuItem[]>();
    for (const item of data.menu) {
      const list = grouped.get(item.category);
      if (list) list.push(item);
      else grouped.set(item.category, [item]);
    }
    return Array.from(grouped.entries()).map(([category, items]) => {
      const prices = items.map((i) => i.price);
      return {
        category,
        items,
        count: items.length,
        minPrice: prices.length ? Math.min(...prices) : 0,
        maxPrice: prices.length ? Math.max(...prices) : 0,
        visual: resolveCategoryVisual(category, items),
      };
    });
  }, [data]);

  const showingCategoryGrid =
    activeCategory === CATEGORIES_VIEW && dietFilter === "all" && searchQuery.trim() === "";

  const filteredMenu = useMemo(() => {
    if (!data || showingCategoryGrid) return [];
    const q = searchQuery.trim().toLowerCase();
    return data.menu.filter((item) => {
      if (
        activeCategory !== CATEGORIES_VIEW &&
        activeCategory !== ALL_DISHES_VIEW &&
        item.category !== activeCategory
      ) {
        return false;
      }
      if (dietFilter !== "all" && item.dietType !== dietFilter) return false;
      if (
        q &&
        !item.name.toLowerCase().includes(q) &&
        !item.description.toLowerCase().includes(q) &&
        !item.category.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [activeCategory, data, dietFilter, searchQuery, showingCategoryGrid]);

  const categorySections = useMemo(() => {
    const grouped = new Map<string, BootstrapMenuItem[]>();
    for (const item of filteredMenu) {
      const list = grouped.get(item.category);
      if (list) list.push(item);
      else grouped.set(item.category, [item]);
    }
    return Array.from(grouped.entries()).map(([category, items]) => ({
      category,
      anchorId: `menu-cat-${category.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      items,
    }));
  }, [filteredMenu]);

  const scrollWorkspaceToTop = useCallback(() => {
    if (typeof window === "undefined") return;
    const el = workspaceRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const targetTop = Math.max(0, window.scrollY + rect.top - 138);
    if (rect.top < 110 || window.scrollY > targetTop + 24) {
      window.scrollTo({ top: targetTop, behavior: "smooth" });
    }
  }, []);

  const applyMenuFilter = useCallback(
    (next: { category?: string; diet?: "all" | DietType; search?: string }) => {
      const nextCat = next.category ?? activeCategory;
      const nextDiet = next.diet ?? dietFilter;
      const nextSearch = next.search ?? searchQuery;
      const nextShowCategories =
        nextCat === CATEGORIES_VIEW && nextDiet === "all" && nextSearch.trim() === "";

      const nextIds = new Set<string>();
      if (nextShowCategories) {
        for (const cat of categories) nextIds.add(`cat:${cat}`);
      } else if (data) {
        const q = nextSearch.trim().toLowerCase();
        for (const item of data.menu) {
          if (
            nextCat !== CATEGORIES_VIEW &&
            nextCat !== ALL_DISHES_VIEW &&
            item.category !== nextCat
          ) {
            continue;
          }
          if (nextDiet !== "all" && item.dietType !== nextDiet) continue;
          if (
            q &&
            !item.name.toLowerCase().includes(q) &&
            !item.description.toLowerCase().includes(q) &&
            !item.category.toLowerCase().includes(q)
          ) {
            continue;
          }
          nextIds.add(`dish:${item.itemId}`);
        }
      }

      const wsEl = workspaceRef.current;
      const reduceMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      if (wsEl && !reduceMotion) {
        const wsRect = wsEl.getBoundingClientRect();
        const rects = new Map<string, DOMRect>();
        const ghosts: ExitingGhost[] = [];
        let ghostIdx = 0;

        wsEl.querySelectorAll<HTMLElement>("[data-pos-card]").forEach((el) => {
          const id = el.dataset.posCard || "";
          if (!id) return;
          const r = el.getBoundingClientRect();
          rects.set(id, r);
          if (!nextIds.has(id)) {
            ghosts.push({
              id,
              title: el.dataset.posTitle || "",
              subtitle: el.dataset.posSubtitle || "",
              imageUrl: el.dataset.posImage || "",
              priceLabel: el.dataset.posPrice || "",
              top: r.top - wsRect.top,
              left: r.left - wsRect.left,
              width: r.width,
              height: r.height,
              delayMs: Math.min(ghostIdx++ * 22, 110),
            });
          }
        });

        prevRectsRef.current = rects;
        if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
        setExitingGhosts(ghosts);
        if (ghosts.length > 0) {
          exitTimerRef.current = setTimeout(() => {
            setExitingGhosts([]);
          }, 260);
        }
      } else {
        prevRectsRef.current.clear();
        setExitingGhosts([]);
      }

      if (nextCat !== activeCategory || nextShowCategories !== showingCategoryGrid) {
        setFilterAnimSeq((seq) => seq + 1);
      }

      setShowMobileSidebar(false);
      setActiveCategory(nextCat);
      setDietFilter(nextDiet);
      setSearchQuery(nextSearch);
      requestAnimationFrame(scrollWorkspaceToTop);
    },
    [
      activeCategory,
      categories,
      data,
      dietFilter,
      scrollWorkspaceToTop,
      searchQuery,
      showingCategoryGrid,
    ],
  );

  // FLIP glide surviving cards smoothly upward into freed top grid positions
  useLayoutEffect(() => {
    const prevRects = prevRectsRef.current;
    const wsEl = workspaceRef.current;
    if (!wsEl || prevRects.size === 0) return;

    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (!reduceMotion) {
      const animatedEls: HTMLElement[] = [];
      wsEl.querySelectorAll<HTMLElement>("[data-pos-card]").forEach((el) => {
        const id = el.dataset.posCard || "";
        const prev = prevRects.get(id);
        if (!prev) return;
        const next = el.getBoundingClientRect();
        const dx = prev.left - next.left;
        const dy = prev.top - next.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
        el.style.transition = "none";
        el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
        animatedEls.push(el);
      });

      if (animatedEls.length > 0) {
        void wsEl.offsetHeight;
        requestAnimationFrame(() => {
          for (const el of animatedEls) {
            el.style.transition = "transform 320ms cubic-bezier(0.22, 1, 0.36, 1)";
            el.style.transform = "translate3d(0, 0, 0)";
          }
        });
      }
    }

    prevRectsRef.current = new Map();
  }, [activeCategory, dietFilter, filteredMenu.length, searchQuery, showingCategoryGrid]);

  function addItemToCart(
    item: BootstrapMenuItem,
    selectedIds: string[] = [],
    note = "",
  ) {
    let modDelta = 0;
    const modLabels: string[] = [];
    for (const g of item.modifiers) {
      for (const opt of g.options) {
        if (selectedIds.includes(opt.id)) {
          modDelta += opt.delta;
          modLabels.push(opt.label);
        }
      }
    }
    const unitPrice = item.price + modDelta;
    const sortedIds = [...selectedIds].sort();
    const key = `${item.itemId}:${sortedIds.join(",")}:${note}`;

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.key === key);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx]!, qty: next[idx]!.qty + 1 };
        return next;
      }
      return [
        ...prev,
        {
          key,
          itemId: item.itemId,
          name: item.name,
          unitPrice,
          qty: 1,
          selectedModifierIds: sortedIds,
          modifierLabels: modLabels,
          note,
        },
      ];
    });
  }

  function handleSimpleAdd(item: BootstrapMenuItem) {
    if (item.modifiers.length > 0) {
      setModifierDish(item);
      return;
    }
    addItemToCart(item);
  }

  function adjustQty(key: string, delta: number) {
    setCart((prev) =>
      prev
        .map((c) => (c.key === key ? { ...c, qty: c.qty + delta } : c))
        .filter((c) => c.qty > 0),
    );
  }

  function itemQtyInCart(itemId: string): number {
    return cart.filter((c) => c.itemId === itemId).reduce((acc, c) => acc + c.qty, 0);
  }

  const cartItemCount = cart.reduce((acc, c) => acc + c.qty, 0);
  const cartSubtotal = cart.reduce((acc, c) => acc + c.unitPrice * c.qty, 0);
  const activeDiscount = appliedCoupon ? Math.min(cartSubtotal, appliedCoupon.discountAmount) : 0;
  const taxableSubtotal = Math.max(0, cartSubtotal - activeDiscount);
  const estTax = data ? (taxableSubtotal * data.venue.taxPercent) / 100 : 0;
  const estService = data ? (taxableSubtotal * data.venue.serviceChargePercent) / 100 : 0;
  const estTotal = taxableSubtotal + estTax + estService;

  const hasUpiConfigured = Boolean(
    data?.venue.upiVpa?.trim() || data?.venue.upiQrUrl?.trim(),
  );
  const canPayOnline = Boolean(
    data &&
      data.venue.paymentMode !== "counter_only" &&
      (data.venue.paymentProvider !== "none" || hasUpiConfigured),
  );
  const showPreOrderUpi = Boolean(
    data &&
      canPayOnline &&
      paymentPref === "online" &&
      (hasUpiConfigured || data.venue.paymentProvider === "upi_static") &&
      data.venue.paymentProvider !== "razorpay" &&
      data.venue.paymentProvider !== "stripe",
  );
  const preOrderUpiVpa = data?.venue.upiVpa?.trim() || "";
  const preOrderUpiUri =
    data && preOrderUpiVpa
      ? `upi://pay?pa=${encodeURIComponent(preOrderUpiVpa)}&pn=${encodeURIComponent(data.venue.name)}&am=${estTotal.toFixed(2)}&cu=${data.venue.currencyCode}&tn=${encodeURIComponent(data.table.label)}`
      : "";

  useEffect(() => {
    let active = true;
    if (!showCart || !showPreOrderUpi || !preOrderUpiUri || estTotal <= 0) {
      setPreOrderUpiQr("");
      return;
    }
    void QRCode.toDataURL(preOrderUpiUri, {
      width: 220,
      margin: 1,
      color: { dark: "#181512", light: "#FFFFFF" },
    })
      .then((url) => {
        if (active) setPreOrderUpiQr(url);
      })
      .catch(() => {
        if (active) setPreOrderUpiQr("");
      });
    return () => {
      active = false;
    };
  }, [estTotal, preOrderUpiUri, showCart, showPreOrderUpi]);

  const appliedCouponCode = appliedCoupon?.code ?? "";
  useEffect(() => {
    if (!appliedCouponCode) return;
    if (cartSubtotal <= 0) {
      setAppliedCoupon(null);
      setCouponFeedback("");
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/r/${slug}/coupons/validate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            tableId,
            sig,
            couponCode: appliedCouponCode,
            subtotal: cartSubtotal,
          }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          code?: string;
          discountAmount?: number;
          error?: { message?: string };
        };
        if (ctrl.signal.aborted) return;
        if (!res.ok) {
          setAppliedCoupon(null);
          setCouponFeedback(body.error?.message || "Promo code no longer applies to this cart.");
          return;
        }
        setAppliedCoupon({
          code: body.code || appliedCouponCode,
          discountAmount: body.discountAmount ?? 0,
        });
      } catch {
        // Ignore abort / transient recheck failure
      }
    }, 180);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [appliedCouponCode, cartSubtotal, sig, slug, tableId]);

  async function applyCouponCode() {
    const clean = couponCode.trim().toUpperCase();
    if (!clean) return;
    setCouponBusy(true);
    setCouponFeedback("");
    try {
      const res = await fetch(`/api/r/${slug}/coupons/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tableId, sig, couponCode: clean, subtotal: cartSubtotal }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        code?: string;
        discountAmount?: number;
        error?: { message?: string };
      };
      if (!res.ok) {
        setAppliedCoupon(null);
        setCouponFeedback(body.error?.message || "Invalid promo code.");
        return;
      }
      setAppliedCoupon({ code: body.code || clean, discountAmount: body.discountAmount ?? 0 });
      setCouponFeedback(`Applied ${body.code || clean}.`);
    } catch {
      setCouponFeedback("Could not validate coupon right now.");
    } finally {
      setCouponBusy(false);
    }
  }

  function launchRazorpay(prompt: NonNullable<typeof paymentPrompt>) {
    if (!prompt.publicKeyId || !data) return;
    const openRzp = () => {
      const Rzp = (window as unknown as {
        Razorpay?: new (opts: Record<string, unknown>) => { open: () => void };
      }).Razorpay;
      if (!Rzp) return;
      const rzp = new Rzp({
        key: prompt.publicKeyId,
        amount: prompt.amountMinor,
        currency: prompt.currencyCode,
        name: data.venue.name,
        description: `Order ${prompt.orderId}`,
        order_id: prompt.intentId,
        prefill: {
          name: customerName.trim() || undefined,
          contact: customerPhone.trim() || undefined,
        },
        handler: () => {
          setPaymentPrompt(null);
          setShowTrackerId(prompt.orderId);
        },
      });
      rzp.open();
    };

    if ((window as unknown as { Razorpay?: unknown }).Razorpay) {
      openRzp();
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.onload = openRzp;
    document.body.appendChild(script);
  }

  async function startGatewayIntent(
    orderRef: SavedOrderRef,
    provider: "razorpay" | "stripe" | "upi_static",
    idemKey: string,
  ): Promise<"ok" | "redirected" | "failed"> {
    try {
      const returnUrlObj = new URL(window.location.href);
      returnUrlObj.searchParams.set("openOrder", orderRef.orderId);
      const intentRes = await fetch(`/api/r/${slug}/payments/create-intent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `pay-${idemKey}`,
        },
        body: JSON.stringify({
          orderId: orderRef.orderId,
          trackerToken: orderRef.trackerToken,
          provider,
          returnUrl: returnUrlObj.toString(),
        }),
      });
      if (!intentRes.ok) {
        const errBody = (await intentRes.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        setGatewayRetry({
          orderRef,
          provider,
          idemKey,
          errorMessage: errBody.error?.message || "Could not start online payment. Retry below.",
        });
        return "failed";
      }
      const intentData = (await intentRes.json()) as {
        provider: "razorpay" | "stripe" | "upi_static";
        intentId: string;
        upiUri?: string;
        upiVpa?: string;
        publicKeyId?: string;
        checkoutUrl?: string;
        amount: number;
        amountMinor: number;
        currencyCode: string;
      };
      let upiQrDataUrl = "";
      if (intentData.upiUri) {
        upiQrDataUrl = await QRCode.toDataURL(intentData.upiUri, {
          width: 220,
          margin: 1,
          color: { dark: "#181512", light: "#FFFFFF" },
        }).catch(() => "");
      }
      setGatewayRetry(null);
      setPaymentPrompt({
        provider: intentData.provider,
        orderId: orderRef.orderId,
        total: intentData.amount,
        amountMinor: intentData.amountMinor,
        currencyCode: intentData.currencyCode,
        intentId: intentData.intentId,
        upiUri: intentData.upiUri,
        upiVpa: intentData.upiVpa,
        upiQrDataUrl,
        publicKeyId: intentData.publicKeyId,
        checkoutUrl: intentData.checkoutUrl,
      });
      if (intentData.provider === "stripe" && intentData.checkoutUrl) {
        window.location.assign(intentData.checkoutUrl);
        return "redirected";
      }
      return "ok";
    } catch {
      setGatewayRetry({
        orderRef,
        provider,
        idemKey,
        errorMessage: "Network error reaching payment gateway. Retry below.",
      });
      return "failed";
    }
  }

  async function retryGatewayPayment() {
    if (!gatewayRetry) return;
    setGatewayRetryBusy(true);
    try {
      const outcome = await startGatewayIntent(
        gatewayRetry.orderRef,
        gatewayRetry.provider,
        gatewayRetry.idemKey,
      );
      if (outcome === "ok") {
        setShowTrackerId(null);
      }
    } finally {
      setGatewayRetryBusy(false);
    }
  }

  async function placeOrder(confirmedPriceSync = false) {
    if (!data || cart.length === 0) return;
    const cleanName = customerName.trim();
    const cleanPhone = customerPhone.trim();
    if (cleanName.length < 2) {
      setCheckoutError("Please enter your name (at least 2 characters).");
      document.getElementById("guest-name")?.focus();
      return;
    }
    if (!/^[0-9+\-\s()]{7,20}$/.test(cleanPhone)) {
      setCheckoutError("Please enter a valid mobile number (at least 7 digits).");
      document.getElementById("guest-phone")?.focus();
      return;
    }
    unlockShiftAudio();
    setCheckoutPending(true);
    setCheckoutError("");
    if (!confirmedPriceSync) setPriceChangedNotice(false);
    setUnavailableIds([]);

    try {
      localStorage.setItem(
        `qrdine:guest:${slug}`,
        JSON.stringify({ name: cleanName, phone: cleanPhone }),
      );
    } catch {
      // Ignore storage quota errors
    }

    try {
      const res = await fetch(`/api/r/${slug}/orders`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": checkoutIdemKey,
        },
        body: JSON.stringify({
          tableId,
          sig,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          orderNote: orderNote.trim(),
          couponCode: couponCode.trim(),
          paymentPreference: paymentPref,
          upiRef: showPreOrderUpi ? upiRef.trim() : "",
          upiPaidConfirmed: showPreOrderUpi
            ? upiPaidConfirmed || upiRef.trim().length >= 4
            : false,
          items: cart.map((c) => ({
            itemId: c.itemId,
            qty: c.qty,
            selectedModifierIds: c.selectedModifierIds,
            clientUnitPrice: c.unitPrice,
            note: c.note,
          })),
        }),
      });

      const body = (await res.json()) as {
        orderId?: string;
        status?: string;
        paymentStatus?: string;
        trackerToken?: string;
        total?: number;
        createdAt?: string;
        error?: {
          code?: string;
          message?: string;
          details?: {
            unavailableIds?: string[];
            priceChanges?: {
              itemId: string;
              selectedModifierIds?: string[];
              actual: number;
            }[];
          };
        };
      };

      if (!res.ok) {
        if (body.error?.code === "ITEM_UNAVAILABLE") {
          setUnavailableIds(body.error.details?.unavailableIds ?? []);
          void reloadBootstrap();
        } else if (body.error?.code === "PRICE_CHANGED") {
          const changes = body.error.details?.priceChanges ?? [];
          setCart((prev) =>
            prev.map((c) => {
              const sortedMods = [...c.selectedModifierIds].sort().join(",");
              const ch =
                changes.find(
                  (p) =>
                    p.itemId === c.itemId &&
                    Array.isArray(p.selectedModifierIds) &&
                    [...p.selectedModifierIds].sort().join(",") === sortedMods,
                ) ?? changes.find((p) => p.itemId === c.itemId && !p.selectedModifierIds);
              return ch ? { ...c, unitPrice: ch.actual } : c;
            }),
          );
          setPriceChangedNotice(true);
          setCheckoutIdemKey(crypto.randomUUID());
        }
        setCheckoutError(body.error?.message || "Could not submit order.");
        return;
      }

      const newRef: SavedOrderRef = {
        orderId: body.orderId!,
        trackerToken: body.trackerToken!,
        tableId,
        createdAt: body.createdAt || new Date().toISOString(),
      };
      const initialLive = {
        status: body.status || "pending",
        paymentStatus: body.paymentStatus || "unpaid",
      };
      lastNotifiedRef.current[newRef.orderId] = initialLive;
      setLiveOrderStates((prev) => ({ ...prev, [newRef.orderId]: initialLive }));

      const nextSaved = [newRef, ...savedOrders.filter((o) => o.orderId !== newRef.orderId)].slice(
        0,
        5,
      );
      setSavedOrders(nextSaved);
      try {
        localStorage.setItem(ordersStorageKey, JSON.stringify(nextSaved));
      } catch {
        // Ignore
      }

      // If online gateway (Razorpay / Stripe) requested, initialize payment intent cleanly with retry fallback
      if (paymentPref === "online" && !showPreOrderUpi && data.venue.paymentProvider !== "none") {
        const intentOutcome = await startGatewayIntent(
          newRef,
          data.venue.paymentProvider,
          checkoutIdemKey,
        );
        setCart([]);
        setOrderNote("");
        setCouponCode("");
        setAppliedCoupon(null);
        setCouponFeedback("");
        setUpiRef("");
        setUpiPaidConfirmed(false);
        setCheckoutIdemKey(crypto.randomUUID());
        setShowCart(false);
        if (intentOutcome === "ok") {
          playBellChime("user_order_placed", "customer");
        } else if (intentOutcome === "failed") {
          playBellChime("user_alert", "customer");
        }
        return;
      }

      playBellChime("user_order_placed", "customer");
      setCart([]);
      setOrderNote("");
      setCouponCode("");
      setAppliedCoupon(null);
      setCouponFeedback("");
      setUpiRef("");
      setUpiPaidConfirmed(false);
      setCheckoutIdemKey(crypto.randomUUID());
      setShowCart(false);
      setShowTrackerId(newRef.orderId);
    } catch {
      setCheckoutError("Network error while sending order. Tap Try again safely.");
    } finally {
      setCheckoutPending(false);
    }
  }

  if (!data) {
    return (
      <div className="bg-hospitality-dining min-h-dvh">
        <main className="animate-enter mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-8 text-start">
          <div className="border-t-2 border-[var(--status-danger)] bg-[var(--bg-surface)] p-6 border-x border-b border-[var(--border-subtle)] rounded-[var(--radius-md)]">
            <div className="flex items-center gap-2 text-[var(--status-danger)]">
              <AlertCircle className="h-5 w-5" strokeWidth={1.75} />
              <h1 className="font-display text-xl font-semibold text-[var(--text-primary)]">
                Unable to Open Table Menu
              </h1>
            </div>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              {loadError || "Invalid or expired QR link. Please scan the card on your table again."}
            </p>
            <button
              type="button"
              onClick={() => void reloadBootstrap()}
              className="press-feedback mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-4 text-sm font-semibold text-[var(--text-primary)]"
            >
              <RefreshCw className="h-4 w-4" strokeWidth={1.75} />
              Retry
            </button>
          </div>
        </main>
      </div>
    );
  }

  const { venue, table } = data;
  const activeCatInfo = categoryInfos.find((c) => c.category === activeCategory) ?? null;

  if (introStage !== "ready") {
    return (
      <div style={dynamicBrandVars}>
        <PosLoadingStage
          venueName={venue.name}
          tableLabel={table.label}
          zone={table.zone}
          logoUrl={venue.logoUrl}
          phase={introStage}
          onSkip={() => {
            unlockShiftAudio();
            setIntroStage("ready");
          }}
        />
      </div>
    );
  }

  return (
    <div style={dynamicBrandVars} className="bg-hospitality-dining min-h-dvh pb-28 lg:pb-10">
      {/* Header — Top POS Bar With Mobile Drawer Trigger & Live Order Pill */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-page)]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 px-4 py-3 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5 text-start">
            <button
              type="button"
              onClick={() => setShowMobileSidebar(true)}
              aria-label="Open menu sidebar"
              className="press-feedback inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] lg:hidden"
            >
              <Menu className="h-4 w-4" strokeWidth={1.75} />
            </button>
            {venue.logoUrl ? (
              <Image
                src={venue.logoUrl}
                alt={venue.name}
                width={40}
                height={40}
                unoptimized
                className="h-9 w-9 shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] object-cover sm:h-10 sm:w-10"
              />
            ) : (
              <div className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] text-[var(--accent)] sm:flex">
                <Utensils className="h-5 w-5" strokeWidth={1.75} />
              </div>
            )}
            <div className="min-w-0">
              <h1 className="font-display truncate text-base font-semibold text-[var(--text-primary)] sm:text-lg">
                {venue.name}
              </h1>
              <p className="truncate text-xs font-medium text-[var(--text-secondary)]">
                {table.label} · {table.zone}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={toggleCustomerSound}
              title={soundActive && !soundMuted ? "Order chime active (tap to mute)" : "Enable loud order chimes"}
              aria-label={soundActive && !soundMuted ? "Mute order alert sounds" : "Enable and test order alert sounds"}
              className={`press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-pill)] border px-2.5 text-xs font-semibold ${
                soundActive && !soundMuted
                  ? "border-[var(--status-ready)] bg-[var(--status-ready-bg)] text-[var(--status-ready)]"
                  : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {soundActive && !soundMuted ? (
                <>
                  <Volume2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                  <span className="hidden sm:inline">Sound On</span>
                </>
              ) : (
                <>
                  <VolumeX className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                  <span className="hidden sm:inline">{soundMuted ? "Muted" : "Alert Chime"}</span>
                </>
              )}
            </button>

            {venue.supportedLocales.length > 1 && (
              <label className="relative hidden min-h-[40px] items-center rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-semibold text-[var(--text-primary)] sm:inline-flex">
                <Globe className="me-1.5 h-3.5 w-3.5 text-[var(--text-muted)]" strokeWidth={1.75} />
                <select
                  aria-label="Menu Language"
                  value={locale}
                  onChange={(e) => {
                    const next = e.target.value;
                    setLocale(next);
                    void reloadBootstrap(next);
                  }}
                  className="bg-transparent pr-1 uppercase focus:outline-none"
                >
                  {venue.supportedLocales.map((loc) => (
                    <option key={loc} value={loc}>
                      {loc.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {savedOrders.length > 0 && (() => {
              const latestState = liveOrderStates[savedOrders[0]!.orderId];
              const shortStatus = formatShortStatusLabel(latestState?.status);
              const isReady = latestState?.status === "ready";
              return (
                <button
                  type="button"
                  onClick={() => {
                    unlockShiftAudio();
                    setShowTrackerId(savedOrders[0]!.orderId);
                  }}
                  className={`press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-pill)] border px-3 text-xs font-semibold text-[var(--text-primary)] ${
                    isReady
                      ? "border-[var(--status-ready)] bg-[var(--status-ready-bg)] text-[var(--status-ready)]"
                      : "border-[var(--border-strong)] bg-[var(--bg-surface)]"
                  }`}
                >
                  <Clock className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                  <span>
                    Orders ({savedOrders.length}){shortStatus ? ` · ${shortStatus}` : ""}
                  </span>
                </button>
              );
            })()}
          </div>
        </div>
      </header>

      {orderToast && (
        <div
          role={orderToast.tone === "danger" ? "alert" : "status"}
          aria-live="polite"
          className="fixed inset-x-3 top-16 z-40 mx-auto max-w-lg"
        >
          <div
            className={`animate-enter flex items-start justify-between gap-3 rounded-[var(--radius-md)] border bg-[var(--bg-surface)]/95 p-3.5 shadow-[var(--shadow-sheet)] backdrop-blur-md ${
              orderToast.tone === "ready" || orderToast.tone === "paid"
                ? "border-[var(--status-ready)]"
                : orderToast.tone === "danger"
                  ? "border-[var(--status-danger)]"
                  : "border-[var(--accent)]"
            }`}
          >
            <div className="flex min-w-0 items-start gap-2.5">
              {orderToast.tone === "ready" ? (
                <Utensils className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-ready)]" strokeWidth={1.75} />
              ) : orderToast.tone === "paid" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-ready)]" strokeWidth={1.75} />
              ) : orderToast.tone === "danger" ? (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-danger)]" strokeWidth={1.75} />
              ) : (
                <ChefHat className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" strokeWidth={1.75} />
              )}
              <div className="min-w-0 text-start">
                <p className="text-sm font-semibold text-[var(--text-primary)]">{orderToast.title}</p>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{orderToast.detail}</p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {savedOrders.some((o) => o.orderId === orderToast.orderId) && (
                <button
                  type="button"
                  onClick={() => {
                    const id = orderToast.orderId;
                    setOrderToast(null);
                    setShowTrackerId(id);
                  }}
                  className="press-feedback inline-flex min-h-[36px] items-center rounded-[var(--radius-sm)] bg-[var(--accent)] px-2.5 text-xs font-semibold text-[var(--accent-contrast)]"
                >
                  View
                </button>
              )}
              <button
                type="button"
                onClick={() => setOrderToast(null)}
                aria-label="Dismiss order update"
                className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
              >
                <X className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3-Column Desktop POS Shell / Single-Column Mobile Workspace */}
      <div className="mx-auto max-w-[1440px] px-4 pt-5 lg:grid lg:grid-cols-[248px_minmax(0,1fr)_336px] lg:items-start lg:gap-5 lg:px-6 xl:grid-cols-[268px_minmax(0,1fr)_368px]">
        {(() => {
          const sidebarSections = (closeOnSelect: boolean) => (
            <div className="space-y-5 text-start">
              <div>
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-[0.1em] text-[var(--text-muted)]">
                    Categories
                  </p>
                  <button
                    type="button"
                    onClick={() => applyMenuFilter({ category: ALL_DISHES_VIEW })}
                    className={`text-xs font-semibold transition-colors ${
                      activeCategory === ALL_DISHES_VIEW
                        ? "text-[var(--accent)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    All Dishes ({data.menu.length})
                  </button>
                </div>

                <nav aria-label="Menu category tabs" className="mt-2.5 space-y-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      applyMenuFilter({ category: CATEGORIES_VIEW, diet: "all", search: "" })
                    }
                    className={`press-feedback flex min-h-[52px] w-full items-center gap-3 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-start transition-colors ${
                      showingCategoryGrid
                        ? "border-s-2 border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] text-[var(--accent)]">
                      <LayoutGrid className="h-4 w-4" strokeWidth={1.75} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-sm">All Categories</span>
                      <span className="block text-[11px] text-[var(--text-muted)]">
                        {categoryInfos.length} food groups
                      </span>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" strokeWidth={1.75} />
                  </button>

                  {categoryInfos.map((info) => {
                    const isCurrent = activeCategory === info.category;
                    return (
                      <button
                        key={info.category}
                        type="button"
                        onClick={() => applyMenuFilter({ category: info.category })}
                        className={`press-feedback flex min-h-[54px] w-full items-center gap-3 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-start transition-colors ${
                          isCurrent
                            ? "border-s-2 border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-subtle)]">
                          <ProgressiveFoodImage
                            src={info.visual.dishSampleUrl}
                            fallbackSrc={info.visual.illustrationUrl}
                            alt={info.category}
                            width={40}
                            height={40}
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <span className="block truncate text-sm">{info.category}</span>
                          <span className="block truncate text-[11px] text-[var(--text-muted)]">
                            {info.count} {info.count === 1 ? "item" : "items"} · From{" "}
                            {venue.currencySymbol}
                            {info.minPrice.toFixed(0)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </nav>
              </div>

              <div className="border-t border-[var(--border-subtle)] pt-4">
                <p className="text-xs font-semibold uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Dietary Preference
                </p>
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { id: "all", label: "All" },
                      { id: "veg", label: "Veg" },
                      { id: "vegan", label: "Vegan" },
                      { id: "non-veg", label: "Non-Veg" },
                    ] as const
                  ).map((f) => {
                    const active = dietFilter === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => applyMenuFilter({ diet: f.id })}
                        className={`press-feedback min-h-[40px] rounded-[var(--radius-sm)] border px-2.5 text-xs font-semibold ${
                          active
                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-page)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        {f.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4 text-xs">
                <p className="font-semibold uppercase tracking-[0.1em] text-[var(--text-muted)]">
                  Service
                </p>
                <button
                  type="button"
                  onClick={() => {
                    if (closeOnSelect) setShowMobileSidebar(false);
                    setShowWaiter(true);
                  }}
                  className="press-feedback flex min-h-[42px] w-full items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                >
                  <Bell className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                  <span>{table.type === "room" ? "Room Assistance" : "Call Waiter"}</span>
                </button>
                {venue.supportedLocales.length > 1 && (
                  <label className="flex min-h-[42px] w-full items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--text-secondary)] sm:hidden">
                    <span className="inline-flex items-center gap-2">
                      <Globe className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                      <span>Language</span>
                    </span>
                    <select
                      aria-label="Mobile menu language"
                      value={locale}
                      onChange={(e) => {
                        const next = e.target.value;
                        setLocale(next);
                        void reloadBootstrap(next);
                        if (closeOnSelect) setShowMobileSidebar(false);
                      }}
                      className="bg-transparent uppercase text-[var(--text-primary)] focus:outline-none"
                    >
                      {venue.supportedLocales.map((loc) => (
                        <option key={loc} value={loc}>
                          {loc.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            </div>
          );

          return (
            <>
              {/* Desktop Left Category Image Rail */}
              <aside
                aria-label="Menu Categories & Quick Filters"
                className="hidden lg:sticky lg:top-[74px] lg:block lg:max-h-[calc(100dvh-90px)] lg:overflow-y-auto"
              >
                <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 p-3.5 backdrop-blur-sm">
                  {sidebarSections(false)}
                </div>
              </aside>

              {/* Mobile Slide-Over Side Panel */}
              {showMobileSidebar && (
                <div
                  className="fixed inset-0 z-50 flex bg-black/70 backdrop-blur-xs lg:hidden"
                  role="dialog"
                  aria-modal="true"
                  aria-label="Menu navigation panel"
                  onClick={() => setShowMobileSidebar(false)}
                >
                  <aside
                    className="flex h-full w-80 max-w-[84vw] flex-col overflow-y-auto border-e border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-start shadow-[var(--shadow-sheet)] safe-pb"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="mb-4 flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                      <div>
                        <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
                          Menu Categories
                        </h2>
                        <p className="text-xs text-[var(--text-muted)]">
                          {table.label} · {table.zone}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowMobileSidebar(false)}
                        aria-label="Close menu sidebar"
                        className="touch-target inline-flex items-center justify-center rounded-[var(--radius-pill)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
                      >
                        <X className="h-5 w-5" strokeWidth={1.75} />
                      </button>
                    </div>
                    {sidebarSections(true)}
                  </aside>
                </div>
              )}
            </>
          );
        })()}

        {/* Center Terminal Workspace */}
        <main className="min-w-0 text-start">
          {!venue.isOpen && (
            <div
              role="status"
              className="mb-4 flex items-center gap-2.5 rounded-[var(--radius-sm)] border border-[var(--status-pending)] bg-[var(--status-pending-bg)] p-3 text-sm font-medium text-[var(--status-pending)]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              <span>Kitchen is currently paused. You can browse categories or call a waiter.</span>
            </div>
          )}

          {gatewayRetry && (
            <div
              role="alert"
              className="mb-5 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-4 text-start"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-danger)]" strokeWidth={1.75} />
                  <div>
                    <p className="text-sm font-semibold text-[var(--text-primary)]">
                      Order {gatewayRetry.orderRef.orderId} Created — Payment Needed
                    </p>
                    <p className="mt-1 text-xs text-[var(--status-danger)]">
                      {gatewayRetry.errorMessage}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setGatewayRetry(null)}
                  aria-label="Dismiss payment retry banner"
                  className="text-[var(--text-muted)]"
                >
                  <X className="h-4 w-4" strokeWidth={1.75} />
                </button>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={gatewayRetryBusy}
                  onClick={() => void retryGatewayPayment()}
                  className="press-feedback inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-3.5 text-xs font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
                >
                  {gatewayRetryBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />}
                  <span>Retry Payment</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowTrackerId(gatewayRetry.orderRef.orderId)}
                  className="press-feedback inline-flex min-h-[40px] items-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 text-xs font-semibold text-[var(--text-primary)]"
                >
                  Track Order
                </button>
              </div>
            </div>
          )}

          {paymentPrompt && (
            <div className="mb-5 rounded-[var(--radius-md)] border border-[var(--accent)] bg-[var(--bg-surface)] p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    Complete Online Payment ({paymentPrompt.orderId})
                  </h2>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    Amount due:{" "}
                    <span className="font-mono-tabular font-semibold">
                      {venue.currencySymbol}
                      {paymentPrompt.total.toFixed(2)}
                    </span>
                    {paymentPrompt.upiVpa && ` · VPA: ${paymentPrompt.upiVpa}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPaymentPrompt(null)}
                  aria-label="Dismiss payment prompt"
                  className="text-[var(--text-muted)]"
                >
                  <X className="h-4 w-4" strokeWidth={1.75} />
                </button>
              </div>

              {paymentPrompt.provider === "upi_static" && (
                <div className="mt-3 flex flex-wrap items-center gap-4">
                  {paymentPrompt.upiQrDataUrl && (
                    <Image
                      src={paymentPrompt.upiQrDataUrl}
                      alt={`UPI payment QR for ${paymentPrompt.orderId}`}
                      width={120}
                      height={120}
                      unoptimized
                      className="h-28 w-28 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-white p-1"
                    />
                  )}
                  <div className="space-y-2">
                    {paymentPrompt.upiUri && (
                      <a
                        href={paymentPrompt.upiUri}
                        className="press-feedback inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-xs font-semibold text-[var(--accent-contrast)]"
                      >
                        Open UPI App
                        <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
                      </a>
                    )}
                    <p className="text-xs text-[var(--text-muted)]">
                      Scan with any UPI app or tap Open UPI App on mobile.
                    </p>
                  </div>
                </div>
              )}

              {paymentPrompt.provider === "razorpay" && (
                <button
                  type="button"
                  onClick={() => launchRazorpay(paymentPrompt)}
                  className="press-feedback mt-3 inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-xs font-semibold text-[var(--accent-contrast)]"
                >
                  Pay Now via Razorpay
                  <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
                </button>
              )}

              {paymentPrompt.provider === "stripe" && paymentPrompt.checkoutUrl && (
                <a
                  href={paymentPrompt.checkoutUrl}
                  className="press-feedback mt-3 inline-flex min-h-[44px] items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-xs font-semibold text-[var(--accent-contrast)]"
                >
                  Continue to Stripe Checkout
                  <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
                </a>
              )}
            </div>
          )}

          {/* POS Search Bar, Category Selector & Mobile Visual Thumbnail Strip */}
          <section
            aria-label="Menu Filters"
            className="space-y-3 border-b border-[var(--border-subtle)] pb-4"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
                  strokeWidth={1.75}
                />
                <input
                  type="search"
                  enterKeyHint="search"
                  value={searchQuery}
                  onChange={(e) => applyMenuFilter({ search: e.target.value })}
                  placeholder="Search dishes or drinks..."
                  aria-label="Search menu"
                  className="block min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] ps-10 pe-10 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => applyMenuFilter({ search: "" })}
                    aria-label="Clear search"
                    className="absolute end-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-4 w-4" strokeWidth={1.75} />
                  </button>
                )}
              </div>

              <label className="relative inline-flex min-h-[44px] w-full items-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-sm sm:w-auto sm:min-w-[220px]">
                <ListFilter className="me-2 h-4 w-4 shrink-0 text-[var(--accent)]" strokeWidth={1.75} />
                <select
                  aria-label="Filter by menu category"
                  value={activeCategory}
                  onChange={(e) => applyMenuFilter({ category: e.target.value })}
                  className="w-full bg-transparent py-1.5 pe-2 text-xs font-semibold text-[var(--text-primary)] focus:outline-none"
                >
                  <option value={CATEGORIES_VIEW}>
                    All Categories ({categoryInfos.length})
                  </option>
                  <option value={ALL_DISHES_VIEW}>
                    All Dishes ({data.menu.length})
                  </option>
                  {categoryInfos.map((info) => (
                    <option key={info.category} value={info.category}>
                      {info.category} ({info.count})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Mobile Visual Category Strip With Sample Food & Drink Images */}
            <div className="space-y-2.5 lg:hidden">
              <div
                className="flex w-full items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                aria-label="Category tabs with sample food images"
              >
                <button
                  type="button"
                  onClick={() =>
                    applyMenuFilter({ category: CATEGORIES_VIEW, diet: "all", search: "" })
                  }
                  className={`press-feedback inline-flex min-h-[42px] shrink-0 items-center gap-2 rounded-[var(--radius-pill)] border px-3 text-xs font-semibold ${
                    showingCategoryGrid
                      ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Categories</span>
                </button>

                {categoryInfos.map((info) => {
                  const isCurrent = activeCategory === info.category;
                  return (
                    <button
                      key={info.category}
                      type="button"
                      onClick={() => applyMenuFilter({ category: info.category })}
                      className={`press-feedback inline-flex min-h-[42px] shrink-0 items-center gap-2 rounded-[var(--radius-pill)] border ps-1.5 pe-3 text-xs font-semibold ${
                        isCurrent
                          ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <span className="relative h-7 w-7 shrink-0 overflow-hidden rounded-full border border-black/20">
                        <ProgressiveFoodImage
                          src={info.visual.dishSampleUrl}
                          fallbackSrc={info.visual.illustrationUrl}
                          alt=""
                          width={28}
                          height={28}
                          showShimmerWhileLoading={false}
                        />
                      </span>
                      <span>{info.category}</span>
                    </button>
                  );
                })}
              </div>

              <div
                className="flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                role="tablist"
                aria-label="Dietary filter"
              >
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "veg", label: "Veg" },
                    { id: "vegan", label: "Vegan" },
                    { id: "non-veg", label: "Non-Veg" },
                  ] as const
                ).map((f) => {
                  const active = dietFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => applyMenuFilter({ diet: f.id })}
                      className={`press-feedback min-h-[36px] shrink-0 rounded-[var(--radius-pill)] border px-3 text-xs font-semibold ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Active Workspace Heading / Back Navigation */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            {showingCategoryGrid ? (
              <div>
                <h2 className="font-display text-xl font-semibold text-[var(--text-primary)] sm:text-2xl">
                  Select a Category
                </h2>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                  Tap a category to open dishes, or filter anytime from Search & Dietary controls.
                </p>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    applyMenuFilter({ category: CATEGORIES_VIEW, diet: "all", search: "" })
                  }
                  className="press-feedback inline-flex min-h-[38px] items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>All Categories</span>
                </button>

                <div className="flex items-center gap-2.5">
                  {activeCatInfo && (
                    <div className="relative h-9 w-9 shrink-0 overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-subtle)]">
                      <ProgressiveFoodImage
                        src={activeCatInfo.visual.dishSampleUrl}
                        fallbackSrc={activeCatInfo.visual.illustrationUrl}
                        alt=""
                        width={36}
                        height={36}
                        showShimmerWhileLoading={false}
                      />
                    </div>
                  )}
                  <div>
                    <h2 className="font-display text-xl font-semibold text-[var(--text-primary)] sm:text-2xl">
                      {activeCatInfo
                        ? activeCatInfo.category
                        : searchQuery.trim()
                          ? `Matches for "${searchQuery.trim()}"`
                          : dietFilter !== "all"
                            ? `${dietFilter.toUpperCase()} Selection`
                            : "All Dishes"}
                    </h2>
                    <p className="font-mono-tabular text-xs text-[var(--text-muted)]">
                      {filteredMenu.length} {filteredMenu.length === 1 ? "item" : "items"}
                      {dietFilter !== "all" ? ` · ${dietFilter}` : ""}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {showingCategoryGrid ? (
              <span className="font-mono-tabular text-xs font-medium text-[var(--text-muted)]">
                {categoryInfos.length} categories · {data.menu.length} items
              </span>
            ) : (
              (dietFilter !== "all" || searchQuery.trim() !== "") && (
                <button
                  type="button"
                  onClick={() => applyMenuFilter({ diet: "all", search: "" })}
                  className="text-xs font-semibold text-[var(--accent)] hover:underline"
                >
                  Clear active filter
                </button>
              )
            )}
          </div>

          {/* Animated Workspace: Ghost Breakdown Overlay + Category Cards OR Active Dishes */}
          <PanelErrorBoundary panelName="Menu List">
            {loadError && (
              <div
                role="alert"
                className="my-4 flex items-center justify-between rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger)]"
              >
                <span>{loadError}</span>
                <button
                  type="button"
                  onClick={() => void reloadBootstrap()}
                  className="inline-flex items-center gap-1 font-semibold underline"
                >
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                  Try again
                </button>
              </div>
            )}

            <div ref={workspaceRef} className="relative mt-4 min-h-[260px]">
              {/* Breakdown Exit Layer For Non-Matching Cards */}
              {exitingGhosts.length > 0 && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
                >
                  {exitingGhosts.map((ghost) => (
                    <div
                      key={`${ghost.id}:${filterAnimSeq}`}
                      style={{
                        top: ghost.top,
                        left: ghost.left,
                        width: ghost.width,
                        height: ghost.height,
                        animationDelay: `${ghost.delayMs}ms`,
                      }}
                      className="pos-breakdown-out absolute flex flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    >
                      <div className="aspect-[16/10] w-full overflow-hidden bg-[var(--bg-subtle)]">
                        {ghost.imageUrl && (
                          <Image
                            src={ghost.imageUrl}
                            alt=""
                            width={400}
                            height={250}
                            unoptimized
                            className="h-full w-full object-cover"
                          />
                        )}
                      </div>
                      <div className="p-3 sm:p-4">
                        <p className="font-display truncate text-sm font-semibold text-[var(--text-primary)]">
                          {ghost.title}
                        </p>
                        <p className="mt-1 truncate text-xs text-[var(--text-muted)]">
                          {ghost.priceLabel || ghost.subtitle}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {loadingMenu ? (
                <MenuGridSkeletonShow count={6} />
              ) : showingCategoryGrid ? (
                <div
                  key={`cats:${filterAnimSeq}`}
                  className="grid grid-cols-2 gap-3 sm:gap-4"
                >
                  {categoryInfos.map((info, idx) => (
                    <button
                      key={info.category}
                      type="button"
                      data-pos-card={`cat:${info.category}`}
                      data-pos-title={info.category}
                      data-pos-subtitle={info.visual.hint}
                      data-pos-image={info.visual.illustrationUrl}
                      data-pos-price={`${info.count} items`}
                      style={{ animationDelay: `${Math.min(idx * 35, 210)}ms` }}
                      onClick={() => applyMenuFilter({ category: info.category })}
                      className="pos-shift-to-top press-feedback group flex flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 text-start transition-colors hover:border-[var(--accent)]"
                    >
                      <div className="relative aspect-[16/10] w-full overflow-hidden bg-[var(--bg-subtle)]">
                        <ProgressiveFoodImage
                          src={info.visual.dishSampleUrl}
                          fallbackSrc={info.visual.illustrationUrl}
                          cornerIconSrc={info.visual.illustrationUrl}
                          alt={info.category}
                          width={400}
                          height={250}
                          className="transition-transform duration-300 group-hover:scale-[1.04]"
                        />

                        <span className="font-mono-tabular absolute end-2 top-2 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-page)]/90 px-2 py-0.5 text-[11px] font-semibold text-[var(--text-primary)] backdrop-blur-xs">
                          {info.count} {info.count === 1 ? "item" : "items"}
                        </span>
                      </div>

                      <div className="flex flex-1 flex-col p-3 sm:p-4">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-display text-base font-semibold leading-snug text-[var(--text-primary)] sm:text-lg">
                            {info.category}
                          </h3>
                          <ChevronRight
                            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)] transition-transform group-hover:translate-x-0.5"
                            strokeWidth={2}
                          />
                        </div>
                        <p className="mt-1 line-clamp-1 text-xs text-[var(--text-secondary)]">
                          {info.visual.hint}
                        </p>
                        <p className="font-mono-tabular mt-auto pt-2.5 text-xs font-medium text-[var(--text-muted)]">
                          From {venue.currencySymbol}
                          {info.minPrice.toFixed(0)}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              ) : categorySections.length === 0 ? (
                <div className="pos-shift-to-top py-12 text-center">
                  <p className="text-sm font-medium text-[var(--text-secondary)]">
                    No dishes match your current filters.
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      applyMenuFilter({ category: CATEGORIES_VIEW, diet: "all", search: "" })
                    }
                    className="press-feedback mt-3 inline-flex min-h-[40px] items-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3.5 text-xs font-semibold text-[var(--text-primary)]"
                  >
                    Back to Categories
                  </button>
                </div>
              ) : (
                <div className="space-y-8">
                  {categorySections.map((section) => (
                    <section
                      key={section.category}
                      id={section.anchorId}
                      data-category={section.category}
                      aria-label={section.category}
                      className="space-y-3.5"
                    >
                      {activeCategory === ALL_DISHES_VIEW && (
                        <div className="flex items-baseline justify-between gap-3 border-b border-[var(--border-subtle)] pb-2">
                          <h3 className="font-display text-lg font-semibold text-[var(--text-primary)]">
                            {section.category}
                          </h3>
                          <span className="font-mono-tabular text-xs font-medium text-[var(--text-muted)]">
                            {section.items.length} {section.items.length === 1 ? "item" : "items"}
                          </span>
                        </div>
                      )}

                      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                        {section.items.map((item, idx) => {
                          const qty = itemQtyInCart(item.itemId);
                          const fallbackArt = resolveCategoryVisual(item.category, []).illustrationUrl;

                          return (
                            <article
                              key={`${item.itemId}:${filterAnimSeq}`}
                              data-pos-card={`dish:${item.itemId}`}
                              data-pos-title={item.name}
                              data-pos-subtitle={item.category}
                              data-pos-image={fallbackArt}
                              data-pos-price={`${venue.currencySymbol}${item.price.toFixed(0)}`}
                              style={{ animationDelay: `${Math.min(idx * 28, 168)}ms` }}
                              className="pos-shift-to-top group flex h-full flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 transition-colors hover:border-[var(--border-strong)]"
                            >
                              <div className="relative aspect-[16/10] w-full overflow-hidden bg-[var(--bg-subtle)]">
                                <ProgressiveFoodImage
                                  src={item.imageUrl}
                                  fallbackSrc={fallbackArt}
                                  alt={item.name}
                                  width={400}
                                  height={250}
                                  className="transition-transform duration-300 group-hover:scale-[1.03]"
                                />

                                <div className="absolute start-2.5 top-2.5 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-page)]/88 px-2 py-0.5 backdrop-blur-xs">
                                  <DietBadge type={item.dietType} />
                                </div>

                                <span className="font-mono-tabular absolute end-2.5 top-2.5 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-page)]/88 px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] backdrop-blur-xs">
                                  {item.prepTimeMins} min
                                </span>
                              </div>

                              <div className="flex flex-1 flex-col p-4 text-start">
                                <h3 className="font-display text-base font-semibold leading-snug text-[var(--text-primary)]">
                                  {item.name}
                                </h3>

                                {item.description && (
                                  <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                                    {item.description}
                                  </p>
                                )}

                                {item.modifiers.length > 0 && item.available && (
                                  <p className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)]">
                                    <SlidersHorizontal className="h-3 w-3" strokeWidth={1.75} />
                                    Customizable
                                  </p>
                                )}

                                {!item.available && (
                                  <p className="mt-2 text-xs font-semibold text-[var(--status-danger)]">
                                    {item.unavailableReason || "Currently unavailable"}
                                  </p>
                                )}

                                <div className="mt-auto flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                                  <span className="font-mono-tabular text-base font-semibold text-[var(--text-primary)]">
                                    {venue.currencySymbol}
                                    {item.price.toFixed(2).replace(/\.00$/, "")}
                                  </span>

                                  {item.available && venue.isOpen && (
                                    <>
                                      {qty === 0 || item.modifiers.length > 0 ? (
                                        <button
                                          type="button"
                                          onClick={() => handleSimpleAdd(item)}
                                          className="press-feedback inline-flex min-h-[40px] min-w-[92px] items-center justify-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                                        >
                                          <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                                          <span>{qty > 0 ? `Add (${qty})` : "Add"}</span>
                                        </button>
                                      ) : (
                                        <div className="inline-flex min-h-[40px] items-center rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-page)]">
                                          <button
                                            type="button"
                                            aria-label={`Remove one ${item.name}`}
                                            onClick={() => {
                                              const entry = cart.find(
                                                (c) => c.itemId === item.itemId,
                                              );
                                              if (entry) adjustQty(entry.key, -1);
                                            }}
                                            className="inline-flex h-10 w-9 items-center justify-center text-[var(--text-primary)]"
                                          >
                                            <Minus className="h-3.5 w-3.5" strokeWidth={2} />
                                          </button>
                                          <span className="font-mono-tabular min-w-[20px] text-center text-xs font-semibold text-[var(--text-primary)]">
                                            {qty}
                                          </span>
                                          <button
                                            type="button"
                                            aria-label={`Add one more ${item.name}`}
                                            onClick={() => handleSimpleAdd(item)}
                                            className="inline-flex h-10 w-9 items-center justify-center"
                                            style={{ color: accessibleLinkColor }}
                                          >
                                            <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                                          </button>
                                        </div>
                                      )}
                                    </>
                                  )}
                                </div>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </div>
          </PanelErrorBoundary>
        </main>

        {/* Right Persistent POS Order Ticket Dock (Desktop) */}
        <PosOrderTicketDock
          tableLabel={table.label}
          zone={table.zone}
          tableType={table.type}
          currencySymbol={venue.currencySymbol}
          isOpen={venue.isOpen}
          cart={cart}
          cartSubtotal={cartSubtotal}
          estCharges={estTax + estService}
          estTotal={estTotal}
          appliedDiscount={activeDiscount}
          couponCode={appliedCoupon?.code}
          savedOrders={savedOrders}
          liveOrderStates={liveOrderStates}
          onAdjustQty={adjustQty}
          onClearCart={() => {
            setCart([]);
            setAppliedCoupon(null);
            setCouponFeedback("");
          }}
          onOpenCheckout={() => setShowCart(true)}
          onOpenWaiter={() => setShowWaiter(true)}
          onOpenTracker={(orderId) => {
            unlockShiftAudio();
            setShowTrackerId(orderId);
          }}
        />
      </div>

      {/* Mobile Bottom Sticky Action Bar */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md safe-pb lg:hidden">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2.5">
          <button
            type="button"
            onClick={() => setShowWaiter(true)}
            className="press-feedback flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3.5 text-sm font-semibold text-[var(--text-primary)]"
          >
            <Bell className="h-4 w-4 text-[var(--accent)]" strokeWidth={1.75} />
            <span>{table.type === "room" ? "Assistance" : "Call Waiter"}</span>
          </button>

          <button
            key={cartItemCount}
            type="button"
            disabled={cartItemCount === 0}
            onClick={() => setShowCart(true)}
            className={`press-feedback flex min-h-[48px] flex-1 items-center justify-between rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-contrast)] disabled:opacity-45 sm:max-w-md ${
              cartItemCount > 0 ? "animate-cart-pulse" : ""
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <ShoppingBag className="h-4 w-4" strokeWidth={1.75} />
              <span>
                {cartItemCount > 0 ? `View Cart (${cartItemCount})` : "Cart is Empty"}
              </span>
            </span>
            {cartItemCount > 0 && (
              <span className="font-mono-tabular">
                {venue.currencySymbol}
                {cartSubtotal.toFixed(2).replace(/\.00$/, "")}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Dish Modifiers Modal */}
      {modifierDish && (
        <DishModifierModal
          item={modifierDish}
          currencySymbol={venue.currencySymbol}
          onClose={() => setModifierDish(null)}
          onConfirm={(ids, note) => {
            addItemToCart(modifierDish, ids, note);
            setModifierDish(null);
          }}
        />
      )}

      {/* Waiter Call Sheet */}
      {showWaiter && (
        <PanelErrorBoundary panelName="Waiter Assistance">
          <WaiterCallDrawer
            slug={slug}
            tableId={tableId}
            tableLabel={`${table.label} (${table.zone})`}
            tableType={table.type}
            sig={sig}
            onClose={() => setShowWaiter(false)}
          />
        </PanelErrorBoundary>
      )}

      {/* Cart & Checkout Drawer */}
      {showCart && (
        <PanelErrorBoundary panelName="Cart Checkout">
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-xs sm:items-center sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cart-dialog-title"
            onClick={() => setShowCart(false)}
          >
            <div
              className="animate-sheet max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sheet)] sm:rounded-[var(--radius-lg)] text-start safe-pb"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                <div>
                  <h2
                    id="cart-dialog-title"
                    className="font-display text-xl font-semibold text-[var(--text-primary)]"
                  >
                    Review Order
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                    {table.label} · {table.zone}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCart(false)}
                  aria-label="Close cart"
                  className="touch-target press-feedback inline-flex items-center justify-center rounded-[var(--radius-pill)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
                >
                  <X className="h-5 w-5" strokeWidth={1.75} />
                </button>
              </div>

              {cart.length === 0 ? (
                <p className="py-8 text-center text-sm text-[var(--text-secondary)]">
                  Your cart is empty.
                </p>
              ) : (
                <div className="mt-4 space-y-5">
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {cart.map((entry) => {
                      const isUnavail = unavailableIds.includes(entry.itemId);
                      return (
                        <div
                          key={entry.key}
                          className={`flex items-start justify-between gap-3 py-3 ${
                            isUnavail ? "bg-[var(--status-danger-bg)] px-2 rounded-[var(--radius-sm)]" : ""
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-[var(--text-primary)]">
                              {entry.name}
                            </p>
                            {entry.modifierLabels.length > 0 && (
                              <p className="text-xs text-[var(--text-muted)]">
                                {entry.modifierLabels.join(", ")}
                              </p>
                            )}
                            {entry.note && (
                              <p className="text-xs text-[var(--text-secondary)]">
                                Note: {entry.note}
                              </p>
                            )}
                            {isUnavail && (
                              <p className="mt-1 text-xs font-semibold text-[var(--status-danger)]">
                                Sold out — remove to continue
                              </p>
                            )}
                            <p className="font-mono-tabular mt-1 text-xs text-[var(--text-secondary)]">
                              {venue.currencySymbol}
                              {(entry.unitPrice * entry.qty).toFixed(2)}
                            </p>
                          </div>

                          <div className="inline-flex min-h-[40px] items-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)]">
                            <button
                              type="button"
                              aria-label={`Decrease ${entry.name}`}
                              onClick={() => adjustQty(entry.key, -1)}
                              className="inline-flex h-10 w-9 items-center justify-center"
                            >
                              <Minus className="h-3.5 w-3.5" strokeWidth={2} />
                            </button>
                            <span className="font-mono-tabular min-w-[20px] text-center text-xs font-semibold">
                              {entry.qty}
                            </span>
                            <button
                              type="button"
                              aria-label={`Increase ${entry.name}`}
                              onClick={() => adjustQty(entry.key, 1)}
                              className="inline-flex h-10 w-9 items-center justify-center"
                            >
                              <Plus className="h-3.5 w-3.5" strokeWidth={2} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {unavailableIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCart((prev) => prev.filter((c) => !unavailableIds.includes(c.itemId)));
                        setUnavailableIds([]);
                        setCheckoutError("");
                        setCheckoutIdemKey(crypto.randomUUID());
                      }}
                      className="press-feedback min-h-[40px] w-full rounded-[var(--radius-sm)] border border-[var(--status-danger)] px-3 text-xs font-semibold text-[var(--status-danger)]"
                    >
                      Remove Unavailable Items
                    </button>
                  )}

                  {/* Customer details & promo code */}
                  <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="guest-name"
                          className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
                        >
                          Your Name *
                        </label>
                        <input
                          id="guest-name"
                          type="text"
                          required
                          maxLength={60}
                          value={customerName}
                          onChange={(e) => setCustomerName(e.target.value)}
                          placeholder="Enter your full name"
                          className="mt-1 block min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="guest-phone"
                          className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
                        >
                          Mobile Number *
                        </label>
                        <input
                          id="guest-phone"
                          type="tel"
                          required
                          inputMode="tel"
                          maxLength={20}
                          value={customerPhone}
                          onChange={(e) => setCustomerPhone(e.target.value)}
                          placeholder="Enter mobile number"
                          className="mt-1 block min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
                        />
                      </div>
                    </div>

                    {data.couponsCount > 0 && (
                      <div>
                        <label
                          htmlFor="promo-code"
                          className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
                        >
                          Promo Code
                        </label>
                        <div className="mt-1 flex gap-2">
                          <input
                            id="promo-code"
                            type="text"
                            maxLength={32}
                            value={couponCode}
                            onChange={(e) => {
                              setCouponCode(e.target.value.toUpperCase());
                              if (appliedCoupon) setAppliedCoupon(null);
                            }}
                            placeholder="Enter promo code"
                            className="font-mono-tabular block min-h-[44px] flex-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm uppercase"
                          />
                          {appliedCoupon ? (
                            <button
                              type="button"
                              onClick={() => {
                                setAppliedCoupon(null);
                                setCouponCode("");
                                setCouponFeedback("");
                              }}
                              className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-3 text-xs font-semibold"
                            >
                              Remove
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={couponBusy || !couponCode.trim()}
                              onClick={() => void applyCouponCode()}
                              className="min-h-[44px] rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-4 text-xs font-semibold disabled:opacity-45"
                            >
                              {couponBusy ? "Checking..." : "Apply"}
                            </button>
                          )}
                        </div>
                        {couponFeedback && (
                          <p
                            className={`mt-1 text-xs ${
                              appliedCoupon ? "text-[var(--status-ready)]" : "text-[var(--status-danger)]"
                            }`}
                          >
                            {couponFeedback}
                          </p>
                        )}
                      </div>
                    )}

                    <div>
                      <label
                        htmlFor="order-note"
                        className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
                      >
                        Kitchen Note (Optional)
                      </label>
                      <input
                        id="order-note"
                        type="text"
                        maxLength={200}
                        enterKeyHint="send"
                        value={orderNote}
                        onChange={(e) => setOrderNote(e.target.value)}
                        placeholder="Allergies, serve together, room delivery note"
                        className="mt-1 block min-h-[44px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-page)] px-3 text-sm"
                      />
                    </div>

                    {venue.paymentMode === "both" && canPayOnline && (
                      <fieldset className="pt-1">
                        <legend className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                          Payment Option
                        </legend>
                        <div className="mt-1.5 grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => setPaymentPref("counter")}
                            className={`min-h-[44px] rounded-[var(--radius-sm)] border px-3 text-xs font-semibold ${
                              paymentPref === "counter"
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
                            }`}
                          >
                            <Receipt className="me-1.5 inline h-3.5 w-3.5" strokeWidth={1.75} />
                            Pay Counter / Waiter
                          </button>
                          <button
                            type="button"
                            onClick={() => setPaymentPref("online")}
                            className={`min-h-[44px] rounded-[var(--radius-sm)] border px-3 text-xs font-semibold ${
                              paymentPref === "online"
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
                            }`}
                          >
                            <Smartphone className="me-1.5 inline h-3.5 w-3.5" strokeWidth={1.75} />
                            {hasUpiConfigured ? "Pay via UPI" : "Pay Online"}
                          </button>
                        </div>
                      </fieldset>
                    )}

                    {showPreOrderUpi && (
                      <div className="space-y-3 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg-page)] p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold uppercase tracking-[0.1em] text-[var(--accent)]">
                            Pay via UPI Before Ordering
                          </span>
                          <span className="font-mono-tabular text-sm font-semibold text-[var(--text-primary)]">
                            {venue.currencySymbol}
                            {estTotal.toFixed(2)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-4">
                          {(() => {
                            const rawStaticQr = venue.upiQrUrl?.trim() || "";
                            const uploadedQr =
                              rawStaticQr && brokenStaticQrUrl !== rawStaticQr ? rawStaticQr : "";
                            const effectiveMode =
                              preOrderUpiQr && uploadedQr
                                ? preOrderQrMode
                                : preOrderUpiQr
                                  ? "dynamic"
                                  : uploadedQr
                                    ? "static"
                                    : null;
                            if (!effectiveMode) return null;
                            return (
                              <div className="space-y-2">
                                {preOrderUpiQr && uploadedQr && (
                                  <div className="flex flex-wrap gap-1.5">
                                    {(
                                      [
                                        { id: "dynamic", label: "Dynamic QR" },
                                        { id: "static", label: "Static QR" },
                                        { id: "both", label: "Show Both" },
                                      ] as const
                                    ).map((opt) => (
                                      <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => setPreOrderQrMode(opt.id)}
                                        className={`min-h-[30px] rounded-[var(--radius-sm)] border px-2 text-[11px] font-semibold ${
                                          preOrderQrMode === opt.id
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                            : "border-[var(--border-subtle)] text-[var(--text-secondary)]"
                                        }`}
                                      >
                                        {opt.label}
                                      </button>
                                    ))}
                                  </div>
                                )}
                                <div className="flex flex-wrap items-start gap-3">
                                  {(effectiveMode === "dynamic" || effectiveMode === "both") && preOrderUpiQr && (
                                    <div className="flex flex-col items-center gap-1">
                                      <Image
                                        src={preOrderUpiQr}
                                        alt={`Scan dynamic QR to pay ${venue.currencySymbol}${estTotal.toFixed(2)} via UPI`}
                                        width={128}
                                        height={128}
                                        unoptimized
                                        className="h-32 w-32 shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-white object-contain p-1.5"
                                      />
                                      <span className="text-[11px] font-medium text-[var(--text-muted)]">
                                        Exact {venue.currencySymbol}
                                        {estTotal.toFixed(2)} pre-filled
                                      </span>
                                    </div>
                                  )}
                                  {(effectiveMode === "static" || effectiveMode === "both") && uploadedQr && (
                                    <div className="flex flex-col items-center gap-1">
                                      <Image
                                        src={uploadedQr}
                                        alt={`Scan static merchant QR via UPI (${venue.currencySymbol}${estTotal.toFixed(2)})`}
                                        width={128}
                                        height={128}
                                        unoptimized
                                        onError={() => setBrokenStaticQrUrl(uploadedQr)}
                                        className="h-32 w-32 shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-white object-contain p-1.5"
                                      />
                                      <span className="text-[11px] font-medium text-[var(--text-muted)]">
                                        Enter {venue.currencySymbol}
                                        {estTotal.toFixed(2)} in app
                                      </span>
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })()}
                          <div className="min-w-0 flex-1 space-y-2 text-xs">
                            {preOrderUpiVpa && (
                              <div className="space-y-1">
                                <span className="block text-[var(--text-muted)]">UPI Address</span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <code className="font-mono-tabular break-all text-xs font-semibold text-[var(--text-primary)]">
                                    {preOrderUpiVpa}
                                  </code>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void navigator.clipboard?.writeText(preOrderUpiVpa);
                                      setUpiCopied(true);
                                      setTimeout(() => setUpiCopied(false), 2000);
                                    }}
                                    className="inline-flex min-h-[30px] items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-2 text-xs font-medium text-[var(--text-primary)]"
                                  >
                                    {upiCopied ? (
                                      <CheckCircle2 className="h-3 w-3 text-[var(--status-ready)]" strokeWidth={1.75} />
                                    ) : (
                                      <Copy className="h-3 w-3" strokeWidth={1.75} />
                                    )}
                                    <span>{upiCopied ? "Copied" : "Copy"}</span>
                                  </button>
                                </div>
                              </div>
                            )}

                            {preOrderUpiUri && (
                              <a
                                href={preOrderUpiUri}
                                className="press-feedback inline-flex min-h-[38px] items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-contrast)]"
                              >
                                <Smartphone className="h-3.5 w-3.5" strokeWidth={1.75} />
                                <span>Open UPI App ({venue.currencySymbol}{estTotal.toFixed(2)})</span>
                              </a>
                            )}
                          </div>
                        </div>

                        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
                          <label className="grid gap-1">
                            <span className="text-xs font-medium text-[var(--text-secondary)]">
                              UPI UTR / Transaction Ref (Optional)
                            </span>
                            <input
                              type="text"
                              maxLength={40}
                              value={upiRef}
                              onChange={(e) => {
                                const val = e.target.value;
                                setUpiRef(val);
                                if (val.trim().length >= 4) setUpiPaidConfirmed(true);
                              }}
                              placeholder="Enter 12-digit UTR or last 4 digits"
                              className="font-mono-tabular min-h-[40px] w-full rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 text-xs"
                            />
                          </label>
                          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
                            <input
                              type="checkbox"
                              checked={upiPaidConfirmed}
                              onChange={(e) => setUpiPaidConfirmed(e.target.checked)}
                              className="h-4 w-4 accent-[var(--accent)]"
                            />
                            <span>
                              I have paid {venue.currencySymbol}
                              {estTotal.toFixed(2)} via UPI
                            </span>
                          </label>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Totals Summary */}
                  <div className="space-y-1 border-t border-[var(--border-subtle)] pt-3 text-sm">
                    <div className="flex justify-between text-[var(--text-secondary)]">
                      <span>Subtotal</span>
                      <span className="font-mono-tabular">
                        {venue.currencySymbol}
                        {cartSubtotal.toFixed(2)}
                      </span>
                    </div>
                    {activeDiscount > 0 && (
                      <div className="flex justify-between text-[var(--status-ready)]">
                        <span>Promo ({appliedCoupon?.code})</span>
                        <span className="font-mono-tabular">
                          -{venue.currencySymbol}
                          {activeDiscount.toFixed(2)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-[var(--text-secondary)]">
                      <span>Estimated Tax & Charges</span>
                      <span className="font-mono-tabular">
                        {venue.currencySymbol}
                        {(estTax + estService).toFixed(2)}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-[var(--border-subtle)] pt-2 text-base font-semibold text-[var(--text-primary)]">
                      <span>Estimated Total</span>
                      <span className="font-mono-tabular">
                        {venue.currencySymbol}
                        {(taxableSubtotal + estTax + estService).toFixed(2)}
                      </span>
                    </div>
                  </div>

                  {checkoutError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger)]"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} />
                      <span>{checkoutError}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={
                      checkoutPending ||
                      unavailableIds.length > 0 ||
                      !venue.isOpen ||
                      (showPreOrderUpi && !upiPaidConfirmed && upiRef.trim().length < 4)
                    }
                    onClick={() => void placeOrder(priceChangedNotice)}
                    className="press-feedback flex min-h-[48px] w-full items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
                  >
                    {checkoutPending && (
                      <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
                    )}
                    <span>
                      {checkoutPending
                        ? "Sending to kitchen..."
                        : priceChangedNotice
                          ? "Confirm Updated Prices & Place Order"
                          : showPreOrderUpi
                            ? "I've Paid via UPI — Place Order"
                            : paymentPref === "online"
                              ? "Place Order & Pay Online"
                              : "Send Order to Kitchen"}
                    </span>
                  </button>
                  {showPreOrderUpi && !upiPaidConfirmed && upiRef.trim().length < 4 && (
                    <p className="text-center text-xs text-[var(--text-muted)]">
                      Complete UPI payment above and check &ldquo;I have paid&rdquo; to place your order.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </PanelErrorBoundary>
      )}

      {/* Live Order Tracker & Feedback Modal */}
      {showTrackerId && savedOrders.length > 0 && (
        <PanelErrorBoundary panelName="Order Tracker">
          <OrderTrackerModal
            slug={slug}
            currencySymbol={venue.currencySymbol}
            orders={savedOrders}
            initialOrderId={showTrackerId}
            notifPermission={notifPermission}
            onEnablePhoneAlerts={() => void enablePhoneAlerts()}
            onOrderSnapshot={handleLiveOrderUpdate}
            onDismissOrder={(dismissId) => {
              const next = savedOrders.filter((o) => o.orderId !== dismissId);
              setSavedOrders(next);
              try {
                localStorage.setItem(ordersStorageKey, JSON.stringify(next));
              } catch {
                // Ignore
              }
              if (next.length === 0) setShowTrackerId(null);
            }}
            onClose={() => setShowTrackerId(null)}
          />
        </PanelErrorBoundary>
      )}
    </div>
  );
}
