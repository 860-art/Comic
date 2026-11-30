"use client";

import { Suspense, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { BookOpen, ChevronRight, Search, X } from "lucide-react";
import ComicCard from "@/components/ComicCard";
import CollapsibleTagRow from "@/components/CollapsibleTagRow";
import SectionTitle from "@/components/SectionTitle";
import { ROUTES } from "@/lib/navigation";
import { API_BASE } from "@/lib/api";
import { loadPublishedComics } from "@/data/pendingComics";

/** 后端 /api/comics 返回的单条数据结构 */
interface ApiComic {
  id: number;
  title: string;
  author: string;
  coverImage: string;
  tags: string[];
}

/** 首页卡片渲染所需的字段 */
interface HomeComic {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  tags: string[];
}

/** 把关键词同步进 URL（?q=），便于分享与刷新；不触发页面导航 */
function syncSearchUrl(keyword: string) {
  const url = new URL(window.location.href);
  const q = keyword.trim();
  if (q) url.searchParams.set("q", q);
  else url.searchParams.delete("q");
  window.history.replaceState(
    null,
    "",
    `${url.pathname}${url.search}${url.hash}`
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-6xl px-4 py-8">
          <div className="h-48 animate-pulse rounded-2xl bg-zinc-100" />
        </div>
      }
    >
      <HomeContent />
    </Suspense>
  );
}

function HomeContent() {
  // URL 里的 ?q=：导航栏搜索框提交后跳到首页，这里接管并同步搜索状态
  const searchParams = useSearchParams();
  const urlQuery = searchParams.get("q") ?? "";
  const [keyword, setKeyword] = useState(urlQuery);

  // 漫画列表：来自后端数据库（app.db），不再使用写死的 MOCK_COMICS
  const [comics, setComics] = useState<HomeComic[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 地址栏关键词变化（导航栏搜索 / 前进后退 / 打开分享链接）→ 同步输入框
  useEffect(() => {
    setKeyword(urlQuery);
  }, [urlQuery]);

  useEffect(() => {
    const load = async () => {
      try {
        // 首次启动后端可能稍慢，先进入 Loading 态
        const res = await fetch(`${API_BASE}/api/comics`);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data: ApiComic[] = await res.json();
        // 后端数据库漫画（权威数据源）
        const fromApi: HomeComic[] = data.map((c) => ({
          id: String(c.id),
          title: c.title,
          author: c.author,
          coverUrl: c.coverImage,
          tags: c.tags,
        }));
        // 本地缓存只补充“纯本地书”（pub- 等非数字 id）；
        // 数字 id 的条目是数据库镜像（cacheApprovedComic 写入），一律以数据库为权威：
        // API 里没有 = 已被管理员删除 → 绝不从缓存复活
        const seen = new Set(fromApi.map((c) => c.id));
        const fromCache: HomeComic[] = loadPublishedComics()
          .filter((c) => !seen.has(c.id) && !/^\d+$/.test(c.id))
          .map((c) => ({
            id: c.id,
            title: c.title,
            author: c.author,
            coverUrl: c.coverUrl,
            tags: c.tags,
          }));
        // 再兜一层：按 id 去重（Map 保留首次出现的条目），确保渲染列表 id 唯一
        const deduped = Array.from(
          new Map([...fromApi, ...fromCache].map((c) => [c.id, c])).values()
        );
        setComics(deduped);
        setError(null);
      } catch (err) {
        console.error("[首页] 拉取漫画列表失败：", err);
        setError("后端服务未响应，请确认已启动 FastAPI（uvicorn main:app --reload）");
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  // ===== 搜索：标题 / 作者 / 标签 模糊匹配，多个关键词用空格分隔（需全部命中）=====
  const query = keyword.trim();
  const filtered = useMemo(() => {
    if (!query) return comics;
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return comics.filter((c) => {
      const haystack = [c.title, c.author, ...c.tags].join(" ").toLowerCase();
      return terms.every((t) => haystack.includes(t));
    });
  }, [comics, query]);

  // 热门标签：从真实漫画数据按出现频次取前 24 个（超过 2 排由
  // CollapsibleTagRow 实测折叠，第二排末尾出现紫色「更多」），点击即搜索
  const hotTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of comics) {
      for (const t of c.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 24)
      .map(([t]) => t);
  }, [comics]);

  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    syncSearchUrl(keyword);
  };

  const clearSearch = () => {
    setKeyword("");
    syncSearchUrl("");
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      {/* 顶部搜索区（替代原「横幅占位区」）：真实搜索书名 / 作者 / 标签 */}
      <section className="relative overflow-hidden rounded-2xl border border-violet-100 bg-gradient-to-br from-violet-50 via-white to-fuchsia-50 px-4 py-9 sm:px-10 sm:py-11">
        <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-violet-200/40 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-20 -left-10 h-52 w-52 rounded-full bg-fuchsia-200/30 blur-3xl" />
        <div className="relative mx-auto max-w-2xl text-center">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 sm:text-2xl">
            发现你的下一部好漫画
          </h1>
          <p className="mt-2 text-sm text-zinc-500">
            搜索书名、作者或题材标签，即刻开始阅读
          </p>
          <form
            onSubmit={submitSearch}
            className="mt-6 flex items-center gap-2 rounded-full border border-zinc-200 bg-white/90 p-1.5 pl-4 shadow-sm backdrop-blur focus-within:border-violet-400 focus-within:ring-2 focus-within:ring-violet-100"
          >
            <Search className="h-5 w-5 shrink-0 text-zinc-400" />
            <input
              type="search"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索漫画名 / 作者 / 标签…"
              aria-label="搜索漫画"
              className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none placeholder:text-zinc-400"
            />
            {keyword && (
              <button
                type="button"
                onClick={clearSearch}
                aria-label="清除搜索"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700"
              >
                <X className="h-4 w-4" />
              </button>
            )}
            <button
              type="submit"
              className="shrink-0 rounded-full bg-violet-500 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-violet-600 sm:px-5"
            >
              搜索
            </button>
          </form>
          {/* 真实数据驱动的热门标签，点击直接填入并搜索；超过 2 排折叠 + 紫色「更多」 */}
          {hotTags.length > 0 && (
            <div className="mt-4 flex items-start justify-center gap-2">
              <span className="shrink-0 pt-1 text-xs text-zinc-400">
                热门标签
              </span>
              <div className="min-w-0 flex-1">
                <CollapsibleTagRow
                  tags={hotTags}
                  onSelect={(tag) => {
                    setKeyword(tag);
                    syncSearchUrl(tag);
                  }}
                  chipClass={(tag) =>
                    `rounded-full border px-3 py-1 text-xs transition-colors ${
                      query === tag
                        ? "border-violet-400 bg-violet-500 text-white"
                        : "border-zinc-200 bg-white/70 text-zinc-600 hover:border-violet-300 hover:text-violet-600"
                    }`
                  }
                  containerClass="justify-center"
                  size="sm"
                />
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="mt-8">
        <SectionTitle
          title={query ? "搜索结果" : "热门漫画"}
          subtitle={
            query ? `找到 ${filtered.length} 部与「${query}」相关的漫画` : undefined
          }
          action={
            query ? (
              <button
                type="button"
                onClick={clearSearch}
                className="flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-900"
              >
                清除搜索
                <X className="h-4 w-4" />
              </button>
            ) : (
              <Link
                href={ROUTES.explore}
                className="flex items-center text-sm text-zinc-500 hover:text-zinc-900"
              >
                查看更多
                <ChevronRight className="h-4 w-4" />
              </Link>
            )
          }
        />

        {/* 加载状态 */}
        {loading && (
          <div className="flex flex-col items-center gap-3 py-20">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-zinc-200 border-t-violet-500" />
            <p className="text-sm text-zinc-400">正在从服务器加载漫画列表...</p>
          </div>
        )}

        {/* 错误状态 */}
        {!loading && error && (
          <div className="rounded-2xl border border-red-200 bg-red-50 py-12 text-center">
            <p className="text-sm text-red-500">{error}</p>
          </div>
        )}

        {/* 数据全部来自 GET /api/comics（+ 本地审核发布的漫画）；
            搜索中：只展示匹配结果；无关键词：展示全部热门漫画 */}
        {!loading && !error && (comics.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-zinc-300 bg-white/60 py-16">
            <BookOpen className="h-10 w-10 text-zinc-300" />
            <p className="text-sm font-medium text-zinc-500">暂无漫画，快去投稿吧</p>
            <Link
              href={ROUTES.upload}
              className="rounded-full bg-violet-500 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-violet-400"
            >
              我要投稿
            </Link>
          </div>
        ) : query && filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-zinc-300 bg-white/60 py-16">
            <Search className="h-10 w-10 text-zinc-300" />
            <p className="text-sm font-medium text-zinc-500">
              没有找到与「{query}」相关的漫画
            </p>
            <p className="text-xs text-zinc-400">换个书名、作者名或标签试试</p>
            <button
              type="button"
              onClick={clearSearch}
              className="mt-1 rounded-full bg-violet-500 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-violet-400"
            >
              清除搜索
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
            {filtered.map((comic, index) => (
              <ComicCard
                key={`${comic.id}-${index}`}
                id={comic.id}
                title={comic.title}
                author={comic.author}
                coverUrl={comic.coverUrl}
                tags={comic.tags}
              />
            ))}
          </div>
        ))}
      </section>
    </div>
  );
}
