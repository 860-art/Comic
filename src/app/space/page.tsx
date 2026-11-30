/* eslint-disable @next/next/no-img-element */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  AtSign,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Hash,
  Heart,
  ImagePlus,
  MessageCircle,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import CommentDrawer from "@/components/CommentDrawer";
import { type CommentItem } from "@/data/comments";
import { ROUTES } from "@/lib/navigation";
import { ALL_TAGS } from "@/data/mockData";
import { getToken, isAdminRole } from "@/lib/auth";
import { formatTime } from "@/lib/time";
import { ME_DEFAULT_AVATAR, ME_DEFAULT_BANNER, ME_DEFAULT_NAME } from "@/data/posts";

/**
 * 个人空间页（数据源：后端数据库 posts 表）：
 * - Banner + 白玻璃卡片 + 头像压交界线（与个人中心同款层级）
 * - 动态列表：GET /api/posts（真实数据库数据），只展示当前登录用户的帖子
 * - 发布抽屉：POST /api/posts（Authorization: Bearer token），成功后重新拉取列表
 * - 删除动态：DELETE /api/posts/{id}（仅作者本人可删）
 * - 未登录：拦截并引导去登录
 */

import { API_BASE } from "@/lib/api";
import { dataUrlToFile, uploadImage } from "@/lib/upload";

/** 后端 GET /api/posts 返回的单条数据结构 */
interface ApiPost {
  id: number;
  content: string | null;
  image_url: string | null;
  image_urls?: string[] | null;
  mention_username?: string | null;
  author_id: number;
  author_username: string;
  likes?: number;
  comment_count?: number;
  created_at: string;
}

/** 后端 GET /api/posts/{id}/comments 返回的单条评论 */
interface ApiComment {
  id: number;
  actor_id: number;
  actor_username: string;
  /** 评论者身份（"admin"/"user"）：管理员昵称染紫 */
  actor_role?: string | null;
  actor_avatar?: string | null;
  content: string;
  image_url?: string | null;
  created_at: string;
}

/** 评论颜色池：CommentItem 需要的无头像兜底背景 */
const COMMENT_COLORS = [
  "bg-violet-500",
  "bg-sky-500",
  "bg-emerald-500",
  "bg-amber-500",
  "bg-rose-500",
];

function apiCommentToItem(c: ApiComment): CommentItem {
  return {
    id: `c-${c.id}`,
    author: c.actor_username,
    authorId: c.actor_id != null ? String(c.actor_id) : undefined,
    authorRole: c.actor_role ?? undefined,
    avatar: c.actor_avatar || undefined,
    color: COMMENT_COLORS[c.id % COMMENT_COLORS.length],
    time: formatTime(c.created_at),
    content: c.content,
    image: c.image_url || undefined,
    likes: 0,
    replies: [],
  };
}

/** 帖子全部配图：image_urls 多图优先，旧单图数据回退 image_url */
function postImages(p: ApiPost): string[] {
  if (p.image_urls && p.image_urls.length > 0) return p.image_urls;
  return p.image_url ? [p.image_url] : [];
}

export default function SpacePage() {
  // 与个人中心同步的资料（头像/背景副本，数据库为最终来源）
  const [nickname, setNickname] = useState(ME_DEFAULT_NAME);
  const [avatarSrc, setAvatarSrc] = useState(ME_DEFAULT_AVATAR);
  const [bannerSrc, setBannerSrc] = useState(ME_DEFAULT_BANNER);
  const [myId, setMyId] = useState<number | null>(null);
  // 我的个人标签（资料页设置）：/api/auth/me 返回，名片下方展示
  const [myTags, setMyTags] = useState<string[]>([]);
  // 我的身份（"admin"/"user"）：名片与动态卡片里的昵称，管理员染紫
  const [myRole, setMyRole] = useState<string | undefined>(undefined);

  // 动态列表（来自后端数据库）+ 加载状态
  const [posts, setPosts] = useState<ApiPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [loggedIn, setLoggedIn] = useState(false);
  const [fans, setFans] = useState(0);

  // 发布抽屉状态
  const [composerOpen, setComposerOpen] = useState(false);
  const [content, setContent] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  // 尚未传完的图片数（预览区显示灰色占位框，传完一张减一）
  const [pendingCount, setPendingCount] = useState(0);
  // @ 好友：当前版本仅支持 @ 管理员（AO），选中后正文后显示紫色徽标并通知对方
  const [mention, setMention] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // 标签选择抽屉（仅作用于本条动态的展示，不写入数据库）
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [customTags, setCustomTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");

  // 删除动态
  const [deleteTarget, setDeleteTarget] = useState<ApiPost | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // ===== 点赞 / 评论 / 图片放大（与他人空间文章功能保持一致） =====
  // 我赞过的动态 id 集合（db-{id}），红心初始状态来自 GET /api/posts/liked
  const [likedIds, setLikedIds] = useState<Set<string>>(new Set());
  // 每条动态的评论数（db-{id} → count）
  const [commentCounts, setCommentCounts] = useState<Record<string, number>>({});
  // 评论抽屉
  const [drawerPost, setDrawerPost] = useState<ApiPost | null>(null);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [likedComments, setLikedComments] = useState<Record<string, boolean>>({});
  // 图片放大浏览：当前打开的图片列表与索引
  const [preview, setPreview] = useState<{ urls: string[]; index: number } | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 2000);
  };

  // 从后端拉取帖子列表（GET /api/posts），并过滤出当前登录用户自己的动态
  const loadPosts = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/posts`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const all: ApiPost[] = await res.json();
      const mine = myId === null ? [] : all.filter((p) => p.author_id === myId);
      setPosts(mine);
      // 每条动态的真实评论数（与他人空间一致）
      const counts: Record<string, number> = {};
      for (const p of mine) counts[`db-${p.id}`] = p.comment_count ?? 0;
      setCommentCounts(counts);
    } catch (err) {
      console.error("[空间] 拉取动态失败：", err);
      showToast("动态加载失败，请确认后端已启动");
    } finally {
      setLoading(false);
    }
  }, [myId]);

  // 我赞过的动态 → 红心初始状态（登录后拉一次）
  useEffect(() => {
    const token = getToken();
    if (!token) return;
    fetch(`${API_BASE}/api/posts/liked`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.post_ids) setLikedIds(new Set(d.post_ids.map((n: number) => `db-${n}`)));
      })
      .catch(() => {});
  }, [myId]);

  // 挂载：读资料副本 + 资料接口确认身份（拿 author_id 用于过滤自己的帖子）
  useEffect(() => {
    const token = getToken();
    setLoggedIn(Boolean(token));
    try {
      const raw = window.localStorage.getItem("userInfo");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.nickname) setNickname(parsed.nickname);
        if (parsed?.avatar) setAvatarSrc(parsed.avatar);
        if (parsed?.banner) setBannerSrc(parsed.banner);
        if (typeof parsed?.fans === "number") setFans(parsed.fans);
      }
    } catch {
      // 忽略
    }

    if (!token) return;
    const loadMe = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = await res.json();
        setMyId(data.user.id);
        if (Array.isArray(data.user.tags)) setMyTags(data.user.tags);
        setMyRole(data.user.role ?? undefined);
        if (data.user.avatar_url) setAvatarSrc(data.user.avatar_url);
        if (data.user.cover_url) setBannerSrc(data.user.cover_url);
      } catch (err) {
        console.error("[空间] 拉取用户信息失败：", err);
      }
    };
    loadMe();
  }, []);

  // myId 就绪后拉取帖子列表
  useEffect(() => {
    if (myId !== null && loggedIn) loadPosts();
    else if (!loggedIn) setLoading(false);
  }, [myId, loggedIn, loadPosts]);

  // 本地选图（支持多选）：逐张上传到 R2，公网 URL 追加到 images（上限 9 张）
  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;
    const room = 9 - images.length;
    if (room <= 0) {
      showToast("最多上传 9 张图片");
      return;
    }
    if (files.length > room) {
      showToast(`最多 9 张，已只保留前 ${room} 张`);
    }
    setUploading(true);
    setPendingCount(files.slice(0, room).length);
    try {
      for (const file of files.slice(0, room)) {
        try {
          const url = await uploadImage(file);
          // 一张传完立刻显示一张：串行逐张上传，绝不一次性并发全部
          setImages((prev) => [...prev, url]);
        } catch (err) {
          showToast(err instanceof Error ? err.message : "图片上传失败");
          break; // 单张失败终止本轮，已成功的保留
        } finally {
          setPendingCount((n) => Math.max(0, n - 1));
        }
      }
    } finally {
      setUploading(false);
    }
  };

  // 标签选择（仅展示用）
  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };
  const addCustomTag = () => {
    const tag = tagInput.trim();
    if (!tag) return;
    if (!customTags.includes(tag)) setCustomTags((prev) => [...prev, tag]);
    if (!selectedTags.includes(tag)) setSelectedTags((prev) => [...prev, tag]);
    setTagInput("");
  };

  // 发布：带 Bearer token POST /api/posts → 成功后重新拉取列表
  const handlePublish = async () => {
    if (!content.trim() && images.length === 0) {
      showToast("写点文字或上传图片吧");
      return;
    }
    const token = getToken();
    if (!token) {
      showToast("请先登录");
      return;
    }
    setPublishing(true);
    try {
      const res = await fetch(`${API_BASE}/api/posts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          content: content.trim() || null,
          image_url: images[0] ?? null,
          images,
          mention,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        showToast(data?.detail ?? "发布失败，请稍后重试");
        return;
      }
      // 成功：清空表单 + 关闭抽屉 + 重新拉取当前页面的帖子列表
      setContent("");
      setImages([]);
      setMention(null);
      setSelectedTags([]);
      setComposerOpen(false);
      showToast("发布成功");
      await loadPosts();
    } catch (err) {
      console.error("[空间] 发布失败：", err);
      showToast("无法连接服务器，请确认后端已启动");
    } finally {
      setPublishing(false);
    }
  };

  // 删除动态：DELETE /api/posts/{id}（后端校验只有作者本人可删）
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const token = getToken();
    if (!token) {
      showToast("请先登录");
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/posts/${deleteTarget.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        showToast(data?.detail ?? "删除失败");
        return;
      }
      setDeleteOpen(false);
      setDeleteTarget(null);
      showToast("已删除");
      await loadPosts();
    } catch (err) {
      console.error("[空间] 删除失败：", err);
      showToast("无法连接服务器");
    }
  };

  // ===== 点赞：POST /api/posts/{id}/like 切换红心（与他人空间同一接口） =====
  const toggleLike = async (post: ApiPost) => {
    const token = getToken();
    if (!token) {
      showToast("请先登录后再点赞");
      return;
    }
    const pid = `db-${post.id}`;
    try {
      const res = await fetch(`${API_BASE}/api/posts/${post.id}/like`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        showToast(data?.detail ?? "点赞失败");
        return;
      }
      const nowLiked = !!data.liked;
      setLikedIds((prev) => {
        const s = new Set(prev);
        if (nowLiked) s.add(pid);
        else s.delete(pid);
        return s;
      });
      setPosts((prev) =>
        prev.map((p) => (p.id === post.id ? { ...p, likes: data.likes ?? p.likes } : p))
      );
      showToast(data.message ?? (nowLiked ? "点赞成功" : "已取消点赞"));
    } catch {
      showToast("无法连接服务器");
    }
  };

  // ===== 评论抽屉：拉取后端评论列表 =====
  const openComments = (post: ApiPost) => {
    setDrawerPost(post);
    setComments([]);
    setCommentsLoading(true);
    fetch(`${API_BASE}/api/posts/${post.id}/comments`)
      .then((r) => {
        if (!r.ok) throw new Error("评论接口不可用");
        return r.json();
      })
      .then((list: ApiComment[]) => setComments(list.map(apiCommentToItem)))
      .catch(() => showToast("评论加载失败，请更新服务器后端"))
      .finally(() => setCommentsLoading(false));
  };

  // ===== 发布评论：POST 后端（成功插入列表最前）；带图先上传 R2 =====
  const publishComment = async (
    content: string,
    imageDataUrl?: string
  ): Promise<boolean> => {
    if (!drawerPost) return false;
    const text = content.trim();
    if (!text && !imageDataUrl) return false;
    const token = getToken();
    if (!token) {
      showToast("请先登录后再评论");
      return false;
    }
    let imageUrl: string | undefined;
    if (imageDataUrl) {
      try {
        imageUrl = await uploadImage(dataUrlToFile(imageDataUrl));
      } catch (err) {
        showToast(err instanceof Error ? err.message : "图片上传失败");
        return false;
      }
    }
    try {
      const res = await fetch(
        `${API_BASE}/api/posts/${drawerPost.id}/comments`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ content: text, image_url: imageUrl ?? null }),
        }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        showToast(data?.detail ?? "评论失败");
        return false;
      }
      const n = data.notification;
      const item = apiCommentToItem({
        id: n.id,
        actor_id: n.actor_id,
        actor_username: n.actor_username,
        actor_role: n.actor_role,
        actor_avatar: n.actor_avatar,
        content: text,
        image_url: n.image_url,
        created_at: new Date().toISOString(),
      });
      setComments((prev) => [item, ...prev]);
      setCommentCounts((prev) => ({
        ...prev,
        [`db-${drawerPost.id}`]: (prev[`db-${drawerPost.id}`] ?? 0) + 1,
      }));
      return true;
    } catch {
      showToast("无法连接服务器");
      return false;
    }
  };

  // 未登录：拦截并引导登录
  if (!loggedIn) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-5 bg-gradient-to-b from-violet-50 via-white to-white px-6 text-center">
        <p className="text-lg font-medium text-zinc-700">
          请先登录才能查看个人空间
        </p>
        <Link
          href={ROUTES.login}
          className="rounded-full bg-violet-500 px-8 py-2.5 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-violet-400"
        >
          登录
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-violet-50 via-white to-white pb-24">
      {/* ===== 顶部 Banner ===== */}
      <div className="relative h-64 w-full">
        <img
          src={bannerSrc}
          alt="空间背景"
          onError={(e) => {
            (e.target as HTMLImageElement).src = ME_DEFAULT_BANNER;
          }}
          className="h-full w-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/25 via-transparent to-black/10" />
        <Link
          href={ROUTES.profile}
          aria-label="返回个人中心"
          className="absolute left-4 top-4 flex h-9 w-9 items-center justify-center rounded-full border border-white/60 bg-white/70 text-zinc-900 shadow-sm backdrop-blur-md transition-colors hover:bg-white"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
      </div>

      <div className="mx-auto max-w-3xl px-4">
        {/* ===== 白色玻璃名片卡片 ===== */}
        <div className="relative -mt-20 rounded-3xl border border-white/60 bg-white/70 shadow-[0_8px_32px_0_rgba(31,38,135,0.12)] backdrop-blur-xl">
          <img
            src={avatarSrc}
            alt="头像"
            onError={(e) => {
              (e.target as HTMLImageElement).src = ME_DEFAULT_AVATAR;
            }}
            className="absolute -top-16 left-6 h-32 w-32 rounded-full object-cover shadow-xl ring-4 ring-white"
          />

          <div className="pl-44 pr-6 pt-8">
            <p
              className={`text-2xl font-bold ${
                isAdminRole(myRole) ? "text-violet-600" : "text-zinc-900"
              }`}
            >
              {nickname}
            </p>
            {/* 我的个人标签：资料页设置，空则不显示 */}
            {myTags.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {myTags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-medium text-violet-600"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 统计区：动态数来自数据库，粉丝/获赞来自真实资料 */}
          <div className="mt-4 grid grid-cols-3 divide-x divide-zinc-200/70 border-t border-zinc-200/70 px-6 py-4">
            <div className="text-center">
              <p className="text-xs text-zinc-400">动态</p>
              <p className="mt-1 text-xl font-bold text-zinc-900">{posts.length}</p>
            </div>
            <div className="text-center">
              <p className="text-xs text-zinc-400">粉丝</p>
              <p className="mt-1 text-xl font-bold text-zinc-900">{fans}</p>
            </div>
            <div className="text-center">
              <p className="text-xs text-zinc-400">获赞</p>
              <p className="mt-1 text-xl font-bold text-zinc-900">
                {posts.reduce((sum, p) => sum + (p.likes ?? 0), 0)}
              </p>
            </div>
          </div>
        </div>

        {/* ===== 我的动态列表 ===== */}
        <div className="mt-6 flex items-center justify-between">
          <h2 className="text-lg font-bold text-zinc-900">动态</h2>
          <CalendarDays className="h-4 w-4 text-zinc-400" />
        </div>

        {/* 加载中 */}
        {loading && (
          <div className="flex items-center justify-center gap-3 py-16">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-zinc-200 border-t-violet-500" />
            <p className="text-sm text-zinc-400">正在加载动态...</p>
          </div>
        )}

        <div className="mt-3 space-y-4">
          {!loading &&
            posts.map((post) => (
              <div
                key={post.id}
                className="rounded-2xl border border-white/60 bg-white/70 p-4 shadow-[0_8px_32px_0_rgba(31,38,135,0.08)] backdrop-blur-xl"
              >
                {/* 用户行：右侧删除入口 */}
                <div className="flex items-center gap-3">
                  <img
                    src={avatarSrc}
                    alt="头像"
                    onError={(e) => {
                      (e.target as HTMLImageElement).src = ME_DEFAULT_AVATAR;
                    }}
                    className="h-10 w-10 rounded-full object-cover"
                  />
                  <p
                    className={`text-sm font-semibold ${
                      isAdminRole(myRole) ? "text-violet-600" : "text-zinc-900"
                    }`}
                  >
                    {post.author_username}
                  </p>
                  <span className="ml-auto text-xs text-zinc-400">
                    {formatTime(post.created_at)}
                  </span>
                  <button
                    type="button"
                    aria-label="删除动态"
                    onClick={() => {
                      setDeleteTarget(post);
                      setDeleteOpen(true);
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-red-500"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                {/* 文字内容 */}
                {post.content && (
                  <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-zinc-800">
                    {post.content}
                  </p>
                )}
                {/* @ 徽标（正文后，紫色提示） */}
                {post.mention_username && (
                  <span className="mt-2 inline-flex items-center gap-0.5 rounded-full bg-violet-100 px-2.5 py-0.5 text-xs font-medium text-violet-600">
                    <AtSign className="h-3 w-3" />
                    {post.mention_username}
                  </span>
                )}
                {/* 配图：与他人空间同款排版（单张/两张网格），点击全屏放大 */}
                {(() => {
                  const urls = postImages(post);
                  if (urls.length === 0) return null;
                  return (
                    <div
                      className={`mt-3 grid gap-2 ${
                        urls.length > 1 ? "grid-cols-2" : "grid-cols-1"
                      }`}
                    >
                      {urls.map((src, i) => (
                        <img
                          key={src}
                          src={src}
                          alt="动态配图"
                          onClick={() => setPreview({ urls, index: i })}
                          className="max-h-80 w-full cursor-zoom-in rounded-xl object-cover transition-opacity hover:opacity-90"
                        />
                      ))}
                    </div>
                  );
                })()}
                {/* 底部操作栏：点赞（红心可切换）+ 评论，与他人空间一致 */}
                <div className="mt-3 flex items-center gap-6 border-t border-white/60 pt-3 text-sm text-zinc-700">
                  <button
                    type="button"
                    aria-label="点赞"
                    onClick={() => toggleLike(post)}
                    className="flex items-center gap-1.5 transition-transform active:scale-75"
                  >
                    <Heart
                      className={`h-4 w-4 transition-colors ${
                        likedIds.has(`db-${post.id}`) ? "fill-red-500 text-red-500" : ""
                      }`}
                    />
                    {post.likes ?? 0}
                  </button>
                  <button
                    type="button"
                    aria-label="评论"
                    onClick={() => openComments(post)}
                    className="flex items-center gap-1.5"
                  >
                    <MessageCircle className="h-4 w-4" />
                    {commentCounts[`db-${post.id}`] ?? 0}
                  </button>
                </div>
              </div>
            ))}
          {!loading && posts.length === 0 && (
            <p className="py-10 text-center text-sm text-zinc-400">
              还没有发布过动态，点击右下角 + 分享一下吧
            </p>
          )}
        </div>
      </div>

      {/* ===== 悬浮发布按钮 ===== */}
      <button
        type="button"
        aria-label="发布动态"
        onClick={() => setComposerOpen(true)}
        className="fixed bottom-6 right-5 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-violet-500 text-white shadow-xl transition-transform hover:bg-violet-400 active:scale-90"
      >
        <Plus className="h-6 w-6" />
      </button>

      {/* ===== 发布动态抽屉 ===== */}
      <div
        onClick={() => setComposerOpen(false)}
        className={`fixed inset-0 z-[80] bg-black/40 backdrop-blur-sm transition-opacity duration-300 ${
          composerOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <div
        className={`fixed inset-x-0 bottom-0 z-[85] transition-transform duration-300 ease-out ${
          composerOpen ? "translate-y-0" : "translate-y-full"
        }`}
      >
        <div className="rounded-t-3xl border-t border-white/60 bg-white/90 shadow-2xl backdrop-blur-xl">
          <div className="flex items-center justify-between px-5 pt-4">
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="text-sm text-zinc-500"
            >
              取消
            </button>
            <p className="text-base font-bold text-zinc-900">写说说</p>
            <button
              type="button"
              onClick={handlePublish}
              disabled={publishing || uploading}
              className="rounded-lg bg-violet-500 px-4 py-1.5 text-sm font-medium text-white transition-colors hover:bg-violet-400 disabled:opacity-50"
            >
              {publishing ? "发布中..." : "发布"}
            </button>
          </div>

          <div className="px-5 py-4">
            <div className="rounded-2xl border border-white/60 bg-white/70 p-4 shadow-sm backdrop-blur-xl">
              <textarea
                rows={5}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="分享什么漫画好呢..."
                className="w-full resize-none bg-transparent text-sm leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
              />
              {selectedTags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {selectedTags.map((tag) => (
                    <span
                      key={tag}
                      className="flex items-center gap-1.5 rounded-full bg-violet-100 px-3 py-1 text-xs font-medium text-violet-600"
                    >
                      #{tag}
                      <button
                        type="button"
                        aria-label={`移除标签 ${tag}`}
                        onClick={() => toggleTag(tag)}
                        className="flex h-4 w-4 items-center justify-center rounded-full bg-violet-200 text-violet-600 hover:bg-violet-300"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {/* 配图预览（多张，可单张移除）+ 添加图片占位框（满 9 张隐藏） */}
              <div className="mt-3 flex flex-wrap gap-3">
                {images.map((src, i) => (
                  <div key={i} className="relative">
                    <img
                      src={src}
                      alt={`配图预览 ${i + 1}`}
                      className="h-24 w-24 rounded-lg object-cover"
                    />
                    <button
                      type="button"
                      aria-label={`移除第 ${i + 1} 张配图`}
                      onClick={() =>
                        setImages((prev) => prev.filter((_, j) => j !== i))
                      }
                      className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-zinc-900/80 text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                {/* 上传中的占位框：串行逐张，传完一张立即换成真实预览 */}
                {Array.from({ length: pendingCount }).map((_, i) => (
                  <div
                    key={`pending-${i}`}
                    className="flex h-24 w-24 items-center justify-center rounded-lg border border-dashed border-violet-300 bg-violet-50"
                  >
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-violet-200 border-t-violet-500" />
                  </div>
                ))}
                {images.length < 9 && (
                  <button
                    type="button"
                    aria-label="添加图片"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex h-24 w-24 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-300 bg-zinc-100/80 text-zinc-400 transition-colors hover:bg-zinc-200/70"
                  >
                    <ImagePlus className="h-6 w-6" />
                    <span className="text-xs">
                      {uploading ? "上传中..." : "添加图片"}
                    </span>
                  </button>
                )}
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {mention ? (
                  <span className="flex items-center gap-1 rounded-full bg-violet-100 px-3 py-1.5 text-xs font-medium text-violet-600">
                    <AtSign className="h-3 w-3" />
                    {mention}
                    <button
                      type="button"
                      aria-label="移除 @"
                      onClick={() => setMention(null)}
                      className="flex h-4 w-4 items-center justify-center rounded-full bg-violet-200 text-violet-600 hover:bg-violet-300"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setMention("AO")}
                    className="flex items-center gap-1 rounded-full bg-zinc-100 px-3 py-1.5 text-xs text-zinc-500 transition-colors hover:bg-zinc-200/70"
                  >
                    <AtSign className="h-3 w-3" />
                    好友
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setTagPickerOpen(true)}
                  className="flex items-center gap-1 rounded-full bg-zinc-100 px-3 py-1.5 text-xs text-zinc-500 transition-colors hover:bg-zinc-200/70"
                >
                  <Hash className="h-3 w-3" />
                  添加标签
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ===== 标签选择抽屉（仅展示用） ===== */}
      <div
        onClick={() => setTagPickerOpen(false)}
        className={`fixed inset-0 z-[90] bg-black/40 backdrop-blur-sm transition-opacity duration-300 ${
          tagPickerOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <div
        className={`fixed inset-x-0 bottom-0 z-[95] transition-transform duration-300 ease-out ${
          tagPickerOpen ? "translate-y-0" : "translate-y-full"
        }`}
      >
        <div className="flex max-h-[70vh] flex-col rounded-t-3xl border-t border-white/60 bg-white/90 shadow-2xl backdrop-blur-xl">
          <div className="shrink-0 px-6 pt-5">
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-zinc-300" />
            <h3 className="text-xl font-bold text-zinc-900">选择标签</h3>
            <p className="mt-1 text-sm text-zinc-500">
              可选漫画标签，也可添加自定义标签（两者互不影响）
            </p>
          </div>
          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
            <div>
              <p className="text-xs text-zinc-400">漫画标签</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {ALL_TAGS.filter((t) => t !== "全部").map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleTag(tag)}
                    className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${
                      selectedTags.includes(tag)
                        ? "border-violet-500 bg-violet-500 text-white"
                        : "border-zinc-200 bg-white/80 text-zinc-700 hover:bg-zinc-100"
                    }`}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            </div>
            {customTags.length > 0 && (
              <div>
                <p className="text-xs text-zinc-400">自定义标签</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {customTags
                    .filter((t) => !(ALL_TAGS as readonly string[]).includes(t))
                    .map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => toggleTag(tag)}
                        className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${
                          selectedTags.includes(tag)
                            ? "border-violet-500 bg-violet-500 text-white"
                            : "border-zinc-200 bg-white/80 text-zinc-700 hover:bg-zinc-100"
                        }`}
                      >
                        #{tag}
                      </button>
                    ))}
                </div>
              </div>
            )}
            <div className="flex gap-2">
              <input
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addCustomTag()}
                placeholder="输入自定义标签"
                className="flex-1 rounded-xl border border-zinc-200 bg-white/80 px-3 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={addCustomTag}
                className="rounded-xl bg-violet-500 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-violet-400 active:scale-95"
              >
                添加
              </button>
            </div>
          </div>
          <div className="shrink-0 px-6 pb-6 pt-2">
            <button
              type="button"
              onClick={() => setTagPickerOpen(false)}
              className="w-full rounded-2xl bg-violet-500 py-3 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-violet-400 active:scale-[0.98]"
            >
              完成（已选 {selectedTags.length} 个）
            </button>
          </div>
        </div>
      </div>

      {/* ===== 删除动态 Action Sheet ===== */}
      <div
        onClick={() => setDeleteOpen(false)}
        className={`fixed inset-0 z-[90] bg-black/40 backdrop-blur-sm transition-opacity duration-300 ${
          deleteOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />
      <div
        className={`fixed inset-x-0 bottom-0 z-[95] transition-transform duration-300 ease-out ${
          deleteOpen ? "translate-y-0" : "translate-y-full"
        }`}
      >
        <div className="mx-3 mb-3 overflow-hidden rounded-3xl border border-white/60 bg-white/90 shadow-2xl backdrop-blur-xl">
          <div className="border-b border-zinc-200/70 px-4 py-3 text-center text-xs text-zinc-400">
            删除后无法恢复，确定删除这条动态吗？
          </div>
          <button
            type="button"
            onClick={confirmDelete}
            className="w-full border-b border-zinc-200/70 py-3.5 text-sm font-semibold text-violet-600 transition-colors hover:bg-zinc-100/70"
          >
            删除
          </button>
          <button
            type="button"
            onClick={() => setDeleteOpen(false)}
            className="w-full py-3.5 text-sm text-zinc-500 transition-colors hover:bg-zinc-100/70"
          >
            取消
          </button>
        </div>
      </div>

      {/* 隐藏的本地文件选择 */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleFile}
      />

      {/* ===== 评论抽屉（与他人空间共用同一组件） ===== */}
      {drawerPost && (
        <CommentDrawer
          open
          onClose={() => setDrawerPost(null)}
          post={{
            title: drawerPost.content?.slice(0, 24) || "动态",
            author: drawerPost.author_username,
          }}
          comments={comments}
          loading={commentsLoading}
          likedComments={likedComments}
          onToggleLike={(id) =>
            setLikedComments((prev) => ({ ...prev, [id]: !prev[id] }))
          }
          onPublish={publishComment}
        />
      )}

      {/* ===== 图片放大浏览：全屏遮罩，多图左右切换，点遮罩/关闭键退出 ===== */}
      {preview && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/90"
          onClick={() => setPreview(null)}
        >
          <button
            type="button"
            aria-label="关闭放大预览"
            onClick={() => setPreview(null)}
            className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur-md transition-colors hover:bg-white/20"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={preview.urls[preview.index]}
            alt="图片放大预览"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[85vh] max-w-full object-contain"
          />
          {preview.urls.length > 1 && (
            <>
              <button
                type="button"
                aria-label="上一张"
                onClick={(e) => {
                  e.stopPropagation();
                  setPreview((p) =>
                    p
                      ? { ...p, index: (p.index - 1 + p.urls.length) % p.urls.length }
                      : p
                  );
                }}
                className="absolute left-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur-md transition-colors hover:bg-white/20"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="下一张"
                onClick={(e) => {
                  e.stopPropagation();
                  setPreview((p) =>
                    p ? { ...p, index: (p.index + 1) % p.urls.length } : p
                  );
                }}
                className="absolute right-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur-md transition-colors hover:bg-white/20"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
              <span className="absolute bottom-6 left-1/2 -translate-x-1/2 rounded-full bg-black/50 px-3 py-1 text-xs text-white">
                {preview.index + 1}/{preview.urls.length}
              </span>
            </>
          )}
        </div>
      )}

      {/* Toast */}
      {toastMsg && (
        <div className="fixed left-1/2 top-1/2 z-[100] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-white/20 bg-black/60 px-6 py-3 text-white backdrop-blur-xl">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
