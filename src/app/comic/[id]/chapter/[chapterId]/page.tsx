/* eslint-disable @next/next/no-img-element */
"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Languages,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { ROUTES } from "@/lib/navigation";
import { getAllComics } from "@/data/pendingComics";
import { type Comic } from "@/data/mockData";
import { saveReadingProgress } from "@/lib/reading-history";

import { API_BASE } from "@/lib/api";
import { getToken, mockLogout } from "@/lib/auth";

/** 后端 GET /api/comics/{id} 返回的数据结构 */
interface ApiComicDetail {
  id: number;
  title: string;
  author: string;
  coverImage: string;
  tags: string[];
  needTranslation: boolean | null;
  chapters: { id: string; title: string; pages: number }[];
}

/** 后端 GET /api/comics/{id}/chapters/{chapterId} 返回的数据结构 */
interface ApiChapter {
  id: string;
  title: string;
  images: string[];
}

/** 后端 POST /api/translate 返回的单个气泡（box 为原图像素坐标 [x, y, w, h]） */
interface TranslateBubble {
  box: [number, number, number, number];
  bg_color: string;
  /** 后端从原气泡文字像素采样出的文字颜色；旧缓存可能没有 → 回退黑白对比色 */
  text_color?: string | null;
  original: string;
  translated: string;
}

/** 把后端取色的 #rrggbb 转为带透明度的 rgba（80% 不透明 + backdrop-blur，通透如漫画气泡） */
function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return `rgba(255,255,255,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/** 根据背景色亮度自动决定文字用黑还是白（RGB 加权平均：亮底黑字、深底白字） */
function contrastTextColor(hex: string): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return "#1a1a1a";
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  // 加权亮度：>150 视为浅色底 → 黑字，否则白字
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#1a1a1a" : "#ffffff";
}

/**
 * 漫画阅读页 /comic/[id]/chapter/[chapterId]（真实后端版）：
 * - 章节 ID 形如 "{comicId}-{chapterId}" 时，请求后端章节接口，
 *   只加载这一话的真实内页图（GET /api/comics/{id}/chapters/{chapterId}）
 * - 本地漫画（种子书/无后端）回退占位画格模式
 * - 打开时自动把 { 漫画ID: 章节ID } 写入 localStorage 的 reading_history，
 *   供详情页『继续阅读』与书架进度条计算使用。
 */
export default function ComicReadPage({
  params,
}: {
  params: Promise<{ id: string; chapterId: string }>;
}) {
  const [comic, setComic] = useState<Comic | null>(null);
  const [chapter, setChapter] = useState<{ id: string; title: string; pages: number } | null>(null);
  // 真实内页图：null 表示占位画格模式（本地种子漫画）
  const [images, setImages] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  // 翻译抽屉开关
  const [isTranslateDrawerOpen, setIsTranslateDrawerOpen] = useState(false);
  // ===== 真实 OCR 翻译（POST /api/translate） =====
  const [isTranslating, setIsTranslating] = useState(false);
  // 每一页的翻译气泡：{ 页下标: [气泡...] }
  const [translations, setTranslations] = useState<Record<number, TranslateBubble[]>>({});
  // 顶部『查看原图 / 查看译文』切换开关
  const [showTranslated, setShowTranslated] = useState(false);
  // 图片原始像素尺寸（后端 box 坐标基于原图，渲染时换算为百分比定位）
  const [imgSizes, setImgSizes] = useState<Record<number, { w: number; h: number }>>({});
  // 每页 <img> 的 DOM 引用（onLoad 里统一经 ref 读取，避免事件对象被复用/置空导致 null 崩溃）
  const imgRefs = useRef<Record<number, HTMLImageElement | null>>({});

  // 图片加载完成：经 ref + 空值保护读取原始宽高，写入 imgSizes 状态（只写一次）
  const handleImgLoad = (index: number) => {
    const el = imgRefs.current[index];
    if (el && el.naturalWidth > 0 && el.naturalHeight > 0) {
      setImgSizes((prev) =>
        prev[index] ? prev : { ...prev, [index]: { w: el.naturalWidth, h: el.naturalHeight } }
      );
    }
  };
  // 每页独立的翻译状态：idle 未翻译 / loading 翻译中 / success 已翻译（流式渲染，互不阻塞）
  type PageTranslateStatus = "idle" | "loading" | "success" | "error";
  const [pageStatus, setPageStatus] = useState<Record<number, PageTranslateStatus>>({});
  // 是否仍有页面在翻译中（普通变量，供顶部 hook 与后续逻辑共用）
  const anyLoading = Object.values(pageStatus).some((s) => s === "loading");
  // 每页翻译开始时间（毫秒时间戳）：用于「翻译超过 2 分钟」的卡死判定
  const pageStartRef = useRef<Record<number, number>>({});
  // 登录过期标志：401 后整章循环立即停止，避免每页都弹一次「重新登录」
  const authExpiredRef = useRef(false);
  // 「服务器忙」提示去重：整章并行提交时可能多页同时收到 429，只弹一次
  const busyToastRef = useRef(false);
  // 滴答时钟：仅存在翻译中的页面时每 10 秒触发一次重渲染，驱动超时按钮出现
  const [nowTick, setNowTick] = useState(0);
  // 注意：所有 Hook 必须放在组件顶部、任何提前 return 之前，
  // 否则加载中/加载完成两次渲染的 Hook 数量不一致会导致页面直接崩溃
  useEffect(() => {
    if (!anyLoading) return;
    const timer = setInterval(() => setNowTick(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [anyLoading]);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  // 翻译抽屉内的设置：翻译方式 Tab / 图片文字识别开关 / 识别质量滑动条
  const [translateTab, setTranslateTab] = useState<"online" | "ai">("online");
  const [ocrEnabled, setOcrEnabled] = useState(true);
  const [ocrQuality, setOcrQuality] = useState(50);
  // 我的 AI 密钥配置（表单内存态）
  const [aiConfig, setAiConfig] = useState({
    service: "Google Gemini",
    apiKey: "",
    model: "gemini-1.5-flash",
    baseUrl: "https://generativelanguage.googleapis.com",
    styleNote: "",
  });
  // 用户正在输入的密钥草稿（空 = 未编辑）
  const [keyDraft, setKeyDraft] = useState("");
  // 已保存的密钥（localStorage user_zhipu_key，BYOK 模式），用于判断底部按钮“保存”/“翻译”并随翻译请求携带
  const [savedKey, setSavedKey] = useState("");

  // 密钥脱敏显示：前 4 位 + **** + 后 4 位（不回显完整明文）
  const maskKey = (key: string) =>
    key.length <= 8 ? "sk-********" : `${key.slice(0, 4)}****${key.slice(-4)}`;

  // 挂载时读取已保存的密钥，输入框回显掩码
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem("user_zhipu_key");
      if (raw) setSavedKey(raw);
    } catch {
      // 读取失败时视为未保存
    }
  }, []);

  useEffect(() => {
    let alive = true;
    params.then(async ({ id, chapterId }) => {
      if (!alive) return;
      // 章节 ID 形如 "{comicId}-{chapterId}"（纯数字）→ 优先走后端真实章节
      const m = /^(\d+)-(\d+)$/.exec(chapterId);
      if (m) {
        try {
          const chRes = await fetch(
            `${API_BASE}/api/comics/${m[1]}/chapters/${m[2]}`
          );
          if (chRes.ok) {
            const ch: ApiChapter = await chRes.json();
            // 拉取漫画详情（章节列表供上一章/下一章导航；失败也能读当前章）
            let detail: ApiComicDetail | null = null;
            try {
              const dRes = await fetch(`${API_BASE}/api/comics/${m[1]}`);
              if (dRes.ok) detail = await dRes.json();
            } catch {
              // 详情失败不影响阅读
            }
            const comicObj: Comic = {
              id,
              title: detail?.title ?? "漫画",
              author: detail?.author ?? "",
              coverUrl: detail?.coverImage ?? "",
              themeColor: "#7C3AED",
              progress: 0,
              status: "连载中",
              updatedAt: "",
              favorites: 0,
              description: "",
              tags: detail?.tags ?? [],
              needTranslation: detail ? detail.needTranslation !== false : true,
              chapters:
                detail?.chapters ??
                [{ id: chapterId, title: ch.title, pages: ch.images.length }],
            };
            // 核心：打开阅读页即记录阅读历史
            saveReadingProgress(id, chapterId);
            setComic(comicObj);
            setChapter({ id: chapterId, title: ch.title, pages: ch.images.length });
            setImages(ch.images); // 只加载这一话的真实图片
            setLoading(false);
            return;
          }
        } catch {
          // 后端未启动 → 走本地兜底
        }
      }
      // 本地兜底：种子漫画 / 本地发布的漫画（占位画格模式）
      const localComic = getAllComics().find((c) => c.id === id);
      const localChapter = localComic?.chapters.find((c) => c.id === chapterId);
      if (!localComic || !localChapter) {
        setNotFound(true);
        setLoading(false);
        return;
      }
      saveReadingProgress(localComic.id, localChapter.id);
      setComic(localComic);
      setChapter(localChapter);
      setImages(null);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [params]);

  // 进入章节：批量读取已翻译页的译文缓存，直接显示存的内容。
  // 纯只读缓存查询，不提交翻译任务、不占排队名额，因此即使别的章节还有
  // 任务在进行，也不会被「服务器忙 / 有翻译任务进行中」挡住。
  useEffect(() => {
    if (!images || images.length === 0 || !chapter || !comic) return;
    let alive = true;
    const loadCached = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/translate/cached`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            comic_id: Number(comic.id) || 0,
            page_ids: images.map((_, i) => `${chapter.id}:${i}`),
            target_lang: "zh",
          }),
        });
        if (!res.ok) return;
        const data: { results?: Record<string, TranslateBubble[]> } =
          await res.json();
        if (!alive || !data.results) return;
        const cached: Record<number, TranslateBubble[]> = {};
        const status: Record<number, PageTranslateStatus> = {};
        for (const [pageId, bubbles] of Object.entries(data.results)) {
          const idx = Number(pageId.split(":").pop());
          if (!Number.isInteger(idx) || idx < 0 || idx >= images.length) continue;
          cached[idx] = Array.isArray(bubbles) ? bubbles : [];
          status[idx] = "success";
        }
        if (Object.keys(status).length === 0) return;
        // 合并而非覆盖：不破坏正在翻译或刚完成的页面状态
        setTranslations((prev) => ({ ...prev, ...cached }));
        setPageStatus((prev) => ({ ...prev, ...status }));
        setShowTranslated(true); // 有译文缓存 → 直接切到译文模式显示
      } catch {
        // 缓存读取失败不影响正常阅读与手动翻译
      }
    };
    loadCached();
    return () => {
      alive = false;
    };
  }, [images, chapter?.id, comic?.id]);

  if (loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-zinc-950">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-white" />
        <p className="text-sm text-white/50">正在加载章节内容...</p>
      </div>
    );
  }

  if (notFound || !comic || !chapter) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-24 text-center">
        <p className="text-lg font-medium text-zinc-700">未找到该章节</p>
        <Link
          href={ROUTES.home}
          className="mt-4 inline-block rounded-full bg-zinc-900 px-5 py-2 text-sm text-white hover:bg-zinc-700"
        >
          返回首页
        </Link>
      </div>
    );
  }

  // 翻译按钮显隐：needTranslation === false 彻底隐藏；true 或字段缺失（老数据）默认显示
  const showTranslate = comic.needTranslation !== false;
  const chapterIndex = comic.chapters.findIndex((c) => c.id === chapter.id);
  const prevChapter = comic.chapters[chapterIndex - 1];
  const nextChapter = comic.chapters[chapterIndex + 1];

  // 保存 AI 密钥：写入 localStorage('user_zhipu_key') → Toast → 保持在当前 Tab 不重置
  const handleSaveKey = () => {
    const key = (keyDraft.trim() || savedKey).trim();
    if (!key) {
      setToastMsg("请先填写 API 密钥");
      setTimeout(() => setToastMsg(null), 2000);
      return;
    }
    try {
      window.localStorage.setItem("user_zhipu_key", key);
    } catch {
      // 存储异常时仍给予保存反馈
    }
    setSavedKey(key);
    setKeyDraft("");
    setToastMsg("密钥已保存");
    setTimeout(() => setToastMsg(null), 2000);
  };

  // ===== 流式翻译：每页独立请求、独立渲染，先返回的页面先显示中文气泡 =====
  // 成功页里：有真实气泡 → 「已汉化」；全是空数组 → 「未识别到文字」
  const successEntries = Object.entries(pageStatus).filter(([, s]) => s === "success");
  const hasAnyBubbles = successEntries.some(([i]) => (translations[Number(i)] ?? []).length > 0);
  const hasEmptyPage = successEntries.some(([i]) => (translations[Number(i)] ?? []).length === 0);
  const hasTranslation = Object.keys(translations).length > 0;

  /**
   * 单页翻译：幂等提交任务（POST /api/translate/tasks）→ 轮询状态直到终态。
   * 后端幂等键 comic_id+page_id+target_lang：已 done 直接返回结果；
   * queued/processing 返回同一 task_id 绝不重复执行；failed 未超限自动重置排队。
   * 整章由 runTranslate 一次性并行调用本函数，各页独立完成、先完成先显示。
   * queueTimeoutMs：队列很长时整章等待时间放宽，避免误报「排队超时」。
   */
  /**
   * 登录过期统一处理：清掉本地失效 Token（否则再点翻译还是 401）、
   * 明确提示「重新登录」并跳登录页（next 带回当前阅读页），
   * 同时本页状态复位为 error —— 顶部按钮不再永远卡在「翻译中」。
   */
  const handleAuthExpired = () => {
    authExpiredRef.current = true;
    mockLogout();
    // 所有 loading 页一并复位：多页章节里其它页不能继续显示「翻译中」
    setPageStatus((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(next)) {
        if (next[Number(k)] === "loading") next[Number(k)] = "error";
      }
      return next;
    });
    setToastMsg("登录已过期，请重新登录");
    setTimeout(() => {
      const back = encodeURIComponent(window.location.pathname + window.location.search);
      window.location.href = `${ROUTES.login}?next=${back}`;
    }, 1500);
  };

  const runTaskForPage = async (
    src: string,
    i: number,
    force: boolean,
    queueTimeoutMs = 5 * 60 * 1000
  ): Promise<boolean> => {
    setPageStatus((prev) => ({ ...prev, [i]: "loading" }));
    pageStartRef.current[i] = Date.now();
    try {
      const token = getToken();
      if (!token) {
        setPageStatus((prev) => ({ ...prev, [i]: "error" }));
        handleAuthExpired();
        return false;
      }
      const res = await fetch(`${API_BASE}/api/translate/tasks`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          comic_id: Number(comic?.id) || 0,
          page_id: `${chapter?.id ?? ""}:${i}`,
          image_url: src,
          lang: "en",
          target_lang: "zh",
          // BYOK：把用户保存的 Key 随任务交给 worker（为空时服务器 Key 兜底）
          api_key: savedKey.trim(),
          force,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        // 后端 get_current_user 的 401 detail 是「Token 无效或已过期」，
        // 原样弹给用户看不懂，还会让页面状态卡在 loading
        setPageStatus((prev) => ({ ...prev, [i]: "error" }));
        handleAuthExpired();
        return false;
      }
      if (res.status === 429) {
        // 队列真的排满（新页需要翻译）→ 统一提示「服务器忙，请稍后再试」；
        // 已翻译页走缓存接口，不会走到这里，也不会再弹「有翻译任务进行中」
        setPageStatus((prev) => ({ ...prev, [i]: "error" }));
        if (!busyToastRef.current) {
          busyToastRef.current = true;
          setToastMsg("服务器忙，请稍后再试");
          setTimeout(() => {
            setToastMsg(null);
            busyToastRef.current = false;
          }, 3000);
        }
        return false;
      }
      if (!res.ok || !data?.task_id) {
        setPageStatus((prev) => ({ ...prev, [i]: "error" }));
        setToastMsg(data?.detail ?? "任务提交失败");
        setTimeout(() => setToastMsg(null), 2500);
        return false;
      }
      // 已完成：直接拿到结果（幂等命中），无需轮询
      if (data.status === "done" && Array.isArray(data.result)) {
        setTranslations((prev) => ({ ...prev, [i]: data.result as TranslateBubble[] }));
        setPageStatus((prev) => ({ ...prev, [i]: "success" }));
        return true;
      }
      if (data.status === "failed") {
        setPageStatus((prev) => ({ ...prev, [i]: "error" }));
        return false;
      }
      // queued / processing → 每 2 秒轮询一次，直到 done/failed。
      // 硬超时随队列规模放宽：整章一次入队时后面的页要排队等前面页翻完，
      // 固定 5 分钟会把正常排队误判成超时（超过 2 分钟仍有「重新翻译」兜底）
      const taskId: number = data.task_id;
      const deadline = Date.now() + queueTimeoutMs;
      for (;;) {
        if (Date.now() > deadline) {
          setPageStatus((prev) => ({ ...prev, [i]: "error" }));
          setToastMsg("翻译排队超时，请稍后点「重新翻译」重试");
          setTimeout(() => setToastMsg(null), 3000);
          return false;
        }
        await new Promise((r) => setTimeout(r, 2000));
        const poll = await fetch(`${API_BASE}/api/translate/tasks/${taskId}`);
        const pd = await poll.json().catch(() => null);
        if (!poll.ok || !pd?.status) {
          setPageStatus((prev) => ({ ...prev, [i]: "error" }));
          return false;
        }
        if (pd.status === "done") {
          setTranslations((prev) => ({
            ...prev,
            [i]: (pd.result ?? []) as TranslateBubble[],
          }));
          setPageStatus((prev) => ({ ...prev, [i]: "success" }));
          return true;
        }
        if (pd.status === "failed") {
          setPageStatus((prev) => ({ ...prev, [i]: "error" }));
          // 后端技术错误 → 用户可操作的简短提示（不再把整串 RuntimeError 糊在画面上）
          const raw = String(pd.error ?? "");
          const hint = raw.includes("未配置 API 密钥")
            ? "翻译失败：请先在「AI 密钥」里填写 API Key"
            : raw.includes("大模型调用失败")
              ? "翻译失败：API Key 无效 / 额度不足 / 超时，请检查后重试"
              : raw.includes("OCR")
                ? "翻译失败：图片识别异常，请点「重新翻译」重试"
                : "翻译失败，请点右上角「重新翻译」重试";
          setToastMsg(hint);
          setTimeout(() => setToastMsg(null), 3000);
          return false;
        }
        // queued / processing → 继续轮询；超过 2 分钟页面右上角出现「重新翻译」
      }
    } catch {
      setPageStatus((prev) => ({ ...prev, [i]: "error" }));
      return false;
    }
  };

  const runTranslate = async (force = false) => {
    const pages = images;
    if (!pages || pages.length === 0) {
      setToastMsg("本章节没有可翻译的内页图");
      setTimeout(() => setToastMsg(null), 2000);
      return;
    }
    if (anyLoading) {
      setToastMsg("正在翻译中，请稍候");
      setTimeout(() => setToastMsg(null), 2000);
      return;
    }
    authExpiredRef.current = false; // 新一轮翻译重置过期标志
    setIsTranslateDrawerOpen(false);
    setShowTranslated(true); // 立即切到译文模式：先完成的页面马上展示气泡

    // 重新翻译：先清空旧的译文与状态，后端 force 会重置任务重跑
    if (force) {
      setTranslations({});
      setPageStatus({});
    }

    // 整章一次性入队：所有页同时提交、各自独立轮询，先完成的页面先渲染。
    // 已翻译页由后端幂等直接返回 done 结果（或进页面时已从缓存加载），
    // 不再被前面的页阻塞；worker 仍单线程串行跑 OCR（2核4G 防 OOM），
    // 排队顺序由后端按用户轮转公平调度，整体耗时不变但等待体验大幅改善。
    // 队列超时按页数放宽：每页约 1 分钟，额外留 5 分钟，上限 30 分钟。
    const queueTimeoutMs =
      Math.min(30, Math.max(5, pages.length + 5)) * 60 * 1000;
    const results = await Promise.all(
      pages.map((src, i) => {
        if (authExpiredRef.current) return Promise.resolve(false);
        // 非重译且该页已有译文（缓存/本次已完成）→ 跳过，绝不重复提交
        if (!force && translations[i] !== undefined) return Promise.resolve(true);
        return runTaskForPage(src, i, force, queueTimeoutMs);
      })
    );
    if (authExpiredRef.current) return; // 已安排跳登录页，不覆盖提示
    const okCount = results.filter(Boolean).length;

    setToastMsg(
      okCount === pages.length
        ? `全部 ${pages.length} 页翻译完成`
        : `完成 ${okCount}/${pages.length} 页，失败页可点右上角「重新翻译」`
    );
    setTimeout(() => setToastMsg(null), 2800);
  };

  /** 单页重新翻译：只清空该页译文与状态、force 重译该页，已成功的页面完全不受影响 */
  const retryPage = async (i: number) => {
    const src = images?.[i];
    if (!src || pageStatus[i] === "loading") return;
    setShowTranslated(true);
    // 清空该页相关数据（旧译文 + 状态）后重新提交翻译
    setTranslations((prev) => {
      const next = { ...prev };
      delete next[i];
      return next;
    });
    const ok = await runTaskForPage(src, i, true);
    setToastMsg(
      ok
        ? `第 ${i + 1} 页翻译完成`
        : `第 ${i + 1} 页翻译失败，可再次点击「重新翻译」重试`
    );
    setTimeout(() => setToastMsg(null), 2500);
  };

  /** 该页是否显示右上角「重新翻译」按钮：翻译失败，或翻译中已超过 2 分钟（疑似卡死） */
  const pageStuck = (i: number): boolean => {
    const status = pageStatus[i];
    if (status === "error") return true;
    if (status === "loading") {
      const started = pageStartRef.current[i];
      return started != null && nowTick > 0 && Date.now() - started > 120000;
    }
    return false;
  };

  // 底部主按钮：拦截无密钥 → 关闭抽屉并调用真实翻译
  const handleMainAction = () => {
    // 拦截：AI 密钥模式下没有可用密钥时不放行
    if (translateTab === "ai" && !savedKey.trim()) {
      setToastMsg("请先填写 API 密钥");
      setTimeout(() => setToastMsg(null), 2000);
      return;
    }
    // 已有译文时按钮是「重新翻译」→ force 清缓存与旧译文后重新保存
    runTranslate(hasTranslation);
  };

  // 底部按钮文案：已有结果 → 重新翻译；AI Tab 未存密钥 → 保存；其余 → 翻译
  const mainActionLabel = hasTranslation
    ? "重新翻译"
    : translateTab === "ai" && !savedKey.trim()
      ? "保存"
      : "翻译";

  // 真实内页 → 渲染 <img>；本地兜底 → 按页数渲染占位画格
  const realImages = images;
  const placeholderPages = Array.from({ length: Math.min(chapter.pages, 8) });

  return (
    <div className="min-h-screen bg-zinc-950 pb-24 text-white">
      {/* 顶部栏：返回详情 + 漫画名/章节名 */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-zinc-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          <Link
            href={ROUTES.comic(comic.id)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 transition-colors hover:bg-white/20"
            aria-label="返回详情页"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{comic.title}</p>
            <p className="truncate text-xs text-white/50">{chapter.title}</p>
          </div>
          {/* 查看原图 / 查看译文 切换开关：有翻译结果后出现在顶部 */}
          {hasTranslation && (
            <div className="ml-auto flex shrink-0 rounded-full border border-white/10 bg-white/5 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setShowTranslated(false)}
                className={`rounded-full px-2.5 py-1 transition-colors ${
                  !showTranslated
                    ? "bg-white/90 font-medium text-zinc-900"
                    : "text-white/60 hover:text-white"
                }`}
              >
                原图
              </button>
              <button
                type="button"
                onClick={() => setShowTranslated(true)}
                className={`rounded-full px-2.5 py-1 transition-colors ${
                  showTranslated
                    ? "bg-white/90 font-medium text-zinc-900"
                    : "text-white/60 hover:text-white"
                }`}
              >
                译文
              </button>
            </div>
          )}
          {/* 翻译入口按钮：needTranslation === false 时整个组件不渲染，无法触发翻译 */}
          {showTranslate && (
            <button
              type="button"
              onClick={() => setIsTranslateDrawerOpen(true)}
              disabled={anyLoading}
              className={`flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors ${
                hasAnyBubbles ? "" : "ml-auto"
              } ${
                hasAnyBubbles
                  ? "border-emerald-400/40 bg-emerald-500/20 text-emerald-300"
                  : hasEmptyPage
                    ? "border-amber-400/40 bg-amber-500/20 text-amber-300"
                    : "border-white/20 bg-white/10 text-white hover:bg-white/20"
              } disabled:cursor-not-allowed disabled:opacity-60`}
            >
              <Languages className="h-3.5 w-3.5" />
              {anyLoading
                ? "翻译中"
                : hasAnyBubbles
                  ? "已汉化"
                  : hasEmptyPage
                    ? "未识别到文字"
                    : "翻译"}
            </button>
          )}
          <span
            className={`shrink-0 text-xs text-white/40 ${showTranslate ? "" : "ml-auto"}`}
          >
            {chapterIndex + 1}/{comic.chapters.length} 章
          </span>
        </div>
      </header>

      {/* 漫画内容：真实内页图 / 占位画格。
          无缝阅读：去掉 space-y（页间零间隙）与 py（上下不留白），图片首尾紧贴 */}
      <main className="mx-auto max-w-3xl px-4">
        {realImages && realImages.length > 0
          ? realImages.map((src, i) => {
              const size = imgSizes[i];
              const status = pageStatus[i] ?? "idle";
              // 译文模式下：已成功页展示气泡；翻译中页展示毛玻璃遮罩
              const bubbles = showTranslated && status === "success" ? translations[i] ?? [] : [];
              return (
                /* 相对定位容器：气泡覆盖层叠加在原图上方，原图本身不做任何修改 */
                <div key={i} className="relative" style={{ containerType: "inline-size" }}>
                  <img
                    ref={(el) => {
                      // 每页一个 ref 槽位；卸载时 React 会以 null 回调，安全清空
                      imgRefs.current[i] = el ?? null;
                    }}
                    src={src}
                    alt={`第 ${i + 1} 页`}
                    className={`block w-full transition-all duration-500 ${
                      status === "loading" ? "blur-sm" : ""
                    }`}
                    onLoad={() => handleImgLoad(i)}
                  />
                  {/* 毛玻璃占位：该页翻译中 → 黑色半透明遮罩 + 旋转图标 + 文案 */}
                  {status === "loading" && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-black/55 backdrop-blur-sm">
                      <Loader2 className="h-6 w-6 animate-spin text-white/90" />
                      <p className="text-xs tracking-wide text-white/80">
                        AI 汉化中<span className="animate-pulse">...</span>
                      </p>
                    </div>
                  )}
                  {/* 右上角「重新翻译」：该页失败，或翻译中超过 2 分钟疑似卡死时出现；
                      点击只重译这一页（清空该页旧数据 force 重跑），已完成的页面不受影响 */}
                  {showTranslated && pageStuck(i) && (
                    <button
                      type="button"
                      onClick={() => retryPage(i)}
                      className="absolute right-3 top-3 z-20 flex items-center gap-1.5 rounded-full border border-white/25 bg-black/75 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-md transition-transform hover:bg-black/90 active:scale-95"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      重新翻译
                    </button>
                  )}
                  {/* 翻译气泡覆盖层：按后端 box 坐标换算百分比定位；
                      背景取气泡原色，文字颜色取自【原文字像素】采样（旧缓存回退黑白）；
                      不裁切 + 高度可撑开 + 按字数自适应字号 → 中文字全部完整露出 */}
                  {size &&
                    bubbles.map((bubble, j) => {
                      const [bx, by, bw, bh] = bubble.box;
                      const n = bubble.translated.length;
                      // cqw = 气泡自身宽度的 1%；译文越长字号越小，保证放得下
                      const fontCqw = n <= 6 ? 9 : n <= 12 ? 7 : n <= 24 ? 5 : 3.6;
                      return (
                        <div
                          key={j}
                          title={`${bubble.original} → ${bubble.translated}`}
                          className="absolute flex items-center justify-center rounded-md p-1 text-center font-bold leading-tight shadow-[0_2px_8px_rgba(0,0,0,0.25)] ring-1 ring-black/10 drop-shadow-sm backdrop-blur-sm"
                          style={{
                            left: `${(bx / size.w) * 100}%`,
                            top: `${(by / size.h) * 100}%`,
                            width: `${(bw / size.w) * 100}%`,
                            minHeight: `${(bh / size.h) * 100}%`,
                            backgroundColor: hexToRgba(bubble.bg_color, 0.8),
                            color: bubble.text_color || contrastTextColor(bubble.bg_color),
                            containerType: "inline-size",
                          }}
                        >
                          <span
                            className="block w-full break-words"
                            style={{
                              fontSize: `clamp(8px, ${fontCqw}cqw, 18px)`,
                              lineHeight: 1.2,
                            }}
                          >
                            {bubble.translated}
                          </span>
                        </div>
                      );
                    })}
                  {/* 该页翻译成功但后端没识别到文字（空数组）→ 明确提示，而不是假装已汉化 */}
                  {status === "success" && (translations[i] ?? []).length === 0 && (
                    <div className="absolute inset-x-0 top-1/2 flex -translate-y-1/2 justify-center">
                      <span className="rounded-full border border-white/15 bg-black/60 px-4 py-1.5 text-xs text-white/70 backdrop-blur-md">
                        未识别到文字
                      </span>
                    </div>
                  )}
                </div>
              );
            })
          : placeholderPages.map((_, i) => (
              <div
                key={i}
                className={`flex aspect-[3/4] w-full items-center justify-center text-sm transition-all duration-700 ${
                  hasTranslation
                    ? "bg-emerald-950/60 text-emerald-200/70 grayscale"
                    : "bg-zinc-900 text-white/30"
                }`}
              >
                {hasTranslation ? (
                  <span className="px-6 text-center leading-relaxed">
                    【汉化】第 {i + 1} 页
                    <br />
                    “这是模拟翻译后的中文台词。”
                  </span>
                ) : (
                  <>第 {i + 1} 页（漫画内容占位）</>
                )}
              </div>
            ))}
        {realImages && realImages.length === 0 && (
          <p className="py-16 text-center text-sm text-white/40">
            这一话还没有上传内页图
          </p>
        )}
      </main>

      {/* 底部：上一章 / 下一章 */}
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-zinc-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          {prevChapter ? (
            <Link
              href={ROUTES.read(comic.id, prevChapter.id)}
              className="flex flex-1 items-center justify-center gap-1 rounded-xl bg-white/10 py-3 text-sm transition-colors hover:bg-white/20"
            >
              <ChevronLeft className="h-4 w-4" />
              上一章
            </Link>
          ) : (
            <span className="flex flex-1 items-center justify-center gap-1 rounded-xl bg-white/5 py-3 text-sm text-white/30">
              <ChevronLeft className="h-4 w-4" />
              上一章
            </span>
          )}
          {nextChapter ? (
            <Link
              href={ROUTES.read(comic.id, nextChapter.id)}
              className="flex flex-1 items-center justify-center gap-1 rounded-xl bg-white/90 py-3 text-sm font-semibold text-zinc-900 transition-colors hover:bg-white"
            >
              下一章
              <ChevronRight className="h-4 w-4" />
            </Link>
          ) : (
            <span className="flex flex-1 items-center justify-center gap-1 rounded-xl bg-white/5 py-3 text-sm text-white/30">
              已是最新一章
              <ChevronRight className="h-4 w-4" />
            </span>
          )}
        </div>
      </nav>

      {/* 翻译设置抽屉：深色玻璃态，底部弹出 70vh */}
      <div
        onClick={() => setIsTranslateDrawerOpen(false)}
        className={`fixed inset-0 z-[70] bg-black/50 backdrop-blur-sm transition-opacity duration-300 ${
          isTranslateDrawerOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <div
        className={`fixed inset-x-0 bottom-0 z-[75] h-[70vh] transition-transform duration-300 ease-out ${
          isTranslateDrawerOpen ? "translate-y-0" : "translate-y-full"
        }`}
      >
        <div className="flex h-full flex-col rounded-t-3xl border-t border-white/10 bg-zinc-900/85 text-white backdrop-blur-xl">
          {/* 顶部：大字标题 + X 关闭 */}
          <div className="shrink-0 px-5 pt-5">
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/20" />
            <div className="flex items-center justify-between">
              <h2 className="text-2xl font-bold">翻译</h2>
              <button
                type="button"
                aria-label="关闭翻译设置"
                onClick={() => setIsTranslateDrawerOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 transition-colors hover:bg-white/20"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 语言选择：源语言 ⇄ 目标语言 */}
            <div className="mt-4 flex items-center justify-between rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
              <div>
                <p className="text-[10px] text-white/40">源语言</p>
                <p className="text-sm font-medium">检测语言</p>
              </div>
              {/* 单向箭头：源语言 → 目标语言 */}
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10">
                <ArrowRight className="h-4 w-4 text-white/70" />
              </div>
              <div className="text-right">
                <p className="text-[10px] text-white/40">目标语言</p>
                <p className="text-sm font-medium">中文 (简体中文)</p>
              </div>
            </div>

            {/* 翻译方式 Tab：选中态用漫画封面主题色高亮 */}
            <div className="mt-4 grid grid-cols-2 gap-2">
              {(
                [
                  { key: "online", label: "在线" },
                  { key: "ai", label: "我的 AI 密钥" },
                ] as const
              ).map((tab) => {
                const active = translateTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setTranslateTab(tab.key)}
                    className={`rounded-xl border px-4 py-2.5 text-sm font-medium transition-colors ${
                      active
                        ? "border-white/20 text-white"
                        : "border-white/10 bg-white/5 text-white/60 hover:bg-white/10"
                    }`}
                    style={active ? { backgroundColor: comic.themeColor } : undefined}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            {/* Tab 说明文字随切换变化 */}
            <p className="mt-2 text-xs text-white/50">
              {translateTab === "online"
                ? "免费在线翻译，无需配置，开箱即用"
                : "填入你自己的 API Key，使用自己的模型额度"}
            </p>
          </div>

          {/* 内容区：在线 → 图片识别选项；我的 AI 密钥 → API 配置表单 */}
          <div className="mt-4 flex-1 space-y-2 overflow-y-auto px-5">
            {translateTab === "online" ? (
              <>
                {/* 开关项：翻译图片中的文字（默认开启）
                    原生 checkbox + peer：无外框无 ring，
                    开启 → 主题色背景、圆点在右；关闭 → 深灰背景、圆点在左 */}
                <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
                  <span className="text-sm">翻译图片中的文字</span>
                  <label className="relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center">
                    <input
                      type="checkbox"
                      checked={ocrEnabled}
                      onChange={(e) => setOcrEnabled(e.target.checked)}
                      className="peer sr-only"
                    />
                    {/* 轨道：默认深灰，选中用 currentColor 继承主题色 */}
                    <div
                      className="h-6 w-11 rounded-full bg-zinc-700 transition-colors peer-checked:bg-current"
                      style={{ color: comic.themeColor }}
                    />
                    {/* 圆点：关闭在左，开启滑到右 */}
                    <div className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-[22px]" />
                  </label>
                </div>

                {/* 滑动条：图片识别质量（快速 ↔ 质量），进度色跟随主题色 */}
                <div className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm">图片识别</span>
                    <span className="text-xs text-white/40">
                      {ocrQuality < 34 ? "偏快速" : ocrQuality > 66 ? "偏质量" : "均衡"}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={ocrQuality}
                    onChange={(e) => setOcrQuality(Number(e.target.value))}
                    className="mt-2 w-full"
                    style={{ accentColor: comic.themeColor }}
                  />
                  <div className="flex justify-between text-[10px] text-white/40">
                    <span>快速</span>
                    <span>质量</span>
                  </div>
                </div>

                {/* 固定展示项：不可点击，无箭头 */}
                <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
                  <span className="text-sm">译文字体</span>
                  <span className="text-xs text-white/40">黑体</span>
                </div>
                <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
                  <span className="text-sm">译文颜色</span>
                  <span className="text-xs text-white/40">适应（默认）</span>
                </div>
              </>
            ) : (
              <>
                {/* 服务下拉框 */}
                <label className="block rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
                  <span className="text-[10px] text-white/40">服务</span>
                  <select
                    value={aiConfig.service}
                    onChange={(e) =>
                      setAiConfig((prev) => ({ ...prev, service: e.target.value }))
                    }
                    className="mt-1 w-full bg-transparent text-sm font-medium text-white focus:outline-none"
                  >
                    <option className="bg-zinc-900">Google Gemini</option>
                    <option className="bg-zinc-900">OpenAI</option>
                    <option className="bg-zinc-900">Anthropic Claude</option>
                    <option className="bg-zinc-900">自定义接口</option>
                  </select>
                </label>

                {/* API 密钥 */}
                <label className="block rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
                  <span className="text-[10px] text-white/40">API 密钥</span>
                  <input
                    type="password"
                    value={keyDraft || (savedKey ? maskKey(savedKey) : "")}
                    onChange={(e) => setKeyDraft(e.target.value)}
                    placeholder="粘贴你的 API 密钥"
                    className="mt-1 w-full bg-transparent text-sm font-medium text-white placeholder:text-white/30 focus:outline-none"
                  />
                </label>

                {/* 模型 */}
                <label className="block rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
                  <span className="text-[10px] text-white/40">模型</span>
                  <input
                    type="text"
                    value={aiConfig.model}
                    onChange={(e) =>
                      setAiConfig((prev) => ({ ...prev, model: e.target.value }))
                    }
                    className="mt-1 w-full bg-transparent text-sm font-medium text-white focus:outline-none"
                  />
                </label>

                {/* 基础网址 */}
                <label className="block rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
                  <span className="text-[10px] text-white/40">基础网址</span>
                  <input
                    type="text"
                    value={aiConfig.baseUrl}
                    onChange={(e) =>
                      setAiConfig((prev) => ({ ...prev, baseUrl: e.target.value }))
                    }
                    className="mt-1 w-full bg-transparent text-sm font-medium text-white focus:outline-none"
                  />
                </label>

                {/* 风格说明（选填） */}
                <label className="block rounded-2xl border border-white/10 bg-white/5 px-4 py-3">
                  <span className="text-[10px] text-white/40">风格说明（选填）</span>
                  <input
                    type="text"
                    value={aiConfig.styleNote}
                    onChange={(e) =>
                      setAiConfig((prev) => ({ ...prev, styleNote: e.target.value }))
                    }
                    placeholder="例如：保持口语化，这是漫画"
                    className="mt-1 w-full bg-transparent text-sm font-medium text-white placeholder:text-white/30 focus:outline-none"
                  />
                </label>
              </>
            )}
          </div>

          {/* 底部大按钮：主题色；文案随状态切换（保存 / 翻译 / 显示原文） */}
          <div className="shrink-0 px-5 pb-6 pt-3">
            <button
              type="button"
              onClick={mainActionLabel === "保存" ? handleSaveKey : handleMainAction}
              className="w-full rounded-2xl py-3.5 text-base font-semibold text-white shadow-lg transition-all hover:brightness-110 active:scale-[0.98]"
              style={{ backgroundColor: comic.themeColor }}
            >
              {mainActionLabel}
            </button>
          </div>
        </div>
      </div>

      {/* 翻译完成 Toast，2.5 秒后自动消失（每页状态已改为原地毛玻璃占位，不再有全屏大遮罩） */}
      {toastMsg && (
        <div className="fixed left-1/2 top-1/2 z-[100] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-emerald-400/30 bg-black/70 px-6 py-3 text-emerald-300 backdrop-blur-xl">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
