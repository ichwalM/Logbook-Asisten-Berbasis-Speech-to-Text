import type { UserProfile } from '../types/api';

const ACCESS_TOKEN_KEY = 'presensi_admin_access_token';
const REFRESH_TOKEN_KEY = 'presensi_admin_refresh_token';
const USER_PROFILE_KEY = 'presensi_admin_user_profile';

export const authStorage = {
  getAccessToken(): string | null {
    try {
      return localStorage.getItem(ACCESS_TOKEN_KEY);
    } catch {
      return null;
    }
  },

  getRefreshToken(): string | null {
    try {
      return localStorage.getItem(REFRESH_TOKEN_KEY);
    } catch {
      return null;
    }
  },

  getUser(): UserProfile | null {
    try {
      const raw = localStorage.getItem(USER_PROFILE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as UserProfile;
    } catch {
      return null;
    }
  },

  saveSession(accessToken: string, refreshToken: string, user: UserProfile): void {
    try {
      localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
      localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
      localStorage.setItem(USER_PROFILE_KEY, JSON.stringify(user));
    } catch {
      // Ignore storage quota errors
    }
  },

  saveTokens(accessToken: string, refreshToken: string): void {
    try {
      localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
      localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
    } catch {
      // Ignore storage quota errors
    }
  },

  clear(): void {
    try {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      localStorage.removeItem(REFRESH_TOKEN_KEY);
      localStorage.removeItem(USER_PROFILE_KEY);
    } catch {
      // Ignore
    }
  },
};
