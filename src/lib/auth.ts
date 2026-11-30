/**
 * 登录状态管理（真实后端版）。
 * - JWT token 由 FastAPI（POST /api/auth/login）签发，存入 localStorage('token')
 * - 判断是否登录 = localStorage 是否存在 token
 * - 前端不再有假登录/假注册逻辑
 */

export interface MockUser {
  isLoggedIn: boolean;
  username: string;
  /** 当前登录用户的数据库 id（跳自己空间用 id 判定，比用户名可靠） */
  userId: number | null;
}

const TOKEN_KEY = "token";
const USERNAME_KEY = "username";
const USER_ID_KEY = "userId";

/** 读取登录状态：以 localStorage 中是否存在 token 为准（SSR 环境返回未登录默认值） */
export function getAuth(): MockUser {
  if (typeof window === "undefined") {
    return { isLoggedIn: false, username: "", userId: null };
  }
  const token = window.localStorage.getItem(TOKEN_KEY);
  const rawId = window.localStorage.getItem(USER_ID_KEY);
  const userId = rawId && /^\d+$/.test(rawId) ? Number(rawId) : null;
  return {
    isLoggedIn: Boolean(token),
    username: window.localStorage.getItem(USERNAME_KEY) ?? "",
    userId,
  };
}

/** 登录成功：保存后端签发的 JWT token、用户名与用户 id */
export function saveLoginSession(username: string, token: string, userId?: number) {
  window.localStorage.setItem(TOKEN_KEY, token);
  window.localStorage.setItem(USERNAME_KEY, username);
  // 旧会话没有 id 时不写脏数据；下次登录自动补上
  if (typeof userId === "number" && Number.isFinite(userId)) {
    window.localStorage.setItem(USER_ID_KEY, String(userId));
  }
}

/** 读取当前 token（后续带 Authorization: Bearer 请求鉴权接口时使用） */
export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

/** 退出登录：清空 token 与用户名 */
export function mockLogout() {
  window.localStorage.removeItem(TOKEN_KEY);
  window.localStorage.removeItem(USERNAME_KEY);
  window.localStorage.removeItem(USER_ID_KEY);
}

/** 是否管理员：后端 user.role === "admin"（昵称染紫等身份展示用） */
export function isAdminRole(role?: string | null): boolean {
  return role === "admin";
}
