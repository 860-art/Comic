/* eslint-disable @next/next/no-img-element */
"use client";

import { useRouter } from "next/navigation";
import { isAdminRole } from "@/lib/auth";

/** 后端 GET /api/posts 返回的 liked_by 单条结构（点赞者公开信息 + 个人标签） */
export interface LikedByUser {
  id: number;
  username: string;
  avatar_url: string | null;
  role?: string;
  tags: string[];
}

/** 无头像时的网络默认图兜底（按用户名生成首字母头像） */
function avatarFallback(name: string): string {
  return `https://ui-avatars.com/api/?name=${encodeURIComponent(name) || "U"}&background=7C3AED&color=fff`;
}

/**
 * 动态卡片「点赞那一排」下方的点赞用户区：
 * 只显示头像 + 名字（点击跳对方空间）——用户标签在用户空间页里展示，
 * 不出现在广场卡片中。点赞者不可能是自己（后端禁止给自己的动态点赞），
 * 一律跳 /space/[id]。
 */
export default function LikedByUsers({ users }: { users?: LikedByUser[] }) {
  const router = useRouter();
  if (!users || users.length === 0) return null;

  return (
    <div className="mt-3 border-t border-zinc-100 pt-3">
      <p className="text-xs text-zinc-400">赞过的用户</p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {users.map((u) => (
          <button
            key={u.id}
            type="button"
            aria-label={`查看 ${u.username} 的空间`}
            onClick={() => router.push(`/space/${u.id}`)}
            className="flex items-center gap-1.5"
          >
            <img
              src={u.avatar_url || avatarFallback(u.username)}
              alt={`${u.username}的头像`}
              className="h-6 w-6 shrink-0 rounded-full object-cover"
            />
            <span
              className={`text-xs font-medium hover:underline ${
                isAdminRole(u.role) ? "text-violet-600" : "text-zinc-700"
              }`}
            >
              {u.username}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
