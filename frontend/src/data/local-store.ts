import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'enviro-monitor-desk:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): Record<string, EntryRow[]> {
  if (typeof window === 'undefined' || !window.localStorage) {
    return {}
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    // 首次访问不在这里播种全量示例；各模块由 seed-loader 按当前模块按需加载，
    // 避免土壤页首屏脚本传输携带全部 18 个模块的种子数据。
    return {}
  }
  try {
    return JSON.parse(raw) as Record<string, EntryRow[]>
  } catch {
    return {}
  }
}

let cache: Record<string, EntryRow[]> | null = null

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...allRows(), [key]: rows }
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}

export function storageKey(): string {
  return STORAGE_KEY
}

/**
 * 跨标签页并发场景下，直接从 localStorage 读取最新整库（绕过本页内存缓存），
 * 供签收/签发这类需要「先校验再落盘」的临界区使用，避免两个页面互相覆盖。
 */
export function readRawStore(): Record<string, EntryRow[]> {
  if (typeof window === 'undefined' || !window.localStorage) {
    return {}
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return {}
  try {
    return JSON.parse(raw) as Record<string, EntryRow[]>
  } catch {
    return {}
  }
}

/** 整库写回并同步本页缓存（与 saveRows 共用同一个 localStorage 键）。 */
export function replaceRawStore(next: Record<string, EntryRow[]>): void {
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}

export { clone }
