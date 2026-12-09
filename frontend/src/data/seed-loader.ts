import { listRows, saveRows, readRawStore } from './local-store'
import type { EntryRow } from './types'

// 各模块示例数据拆成独立 chunk：进入哪个模块才加载哪个模块的种子，
// 土壤页首屏（行可选）不会携带其余 17 个模块的种子文本。
const SEED_LOADERS: Record<string, () => Promise<{ SEED: EntryRow[] }>> = {
  station: () => import('./seed/station'),
  water: () => import('./seed/water'),
  noise: () => import('./seed/noise'),
  air: () => import('./seed/air'),
  soil: () => import('./seed/soil'),
  patrol: () => import('./seed/patrol'),
  device: () => import('./seed/device'),
  lab: () => import('./seed/lab'),
  photo: () => import('./seed/photo'),
  flow: () => import('./seed/flow'),
  plankton: () => import('./seed/plankton'),
  sediment: () => import('./seed/sediment'),
  alert: () => import('./seed/alert'),
  transfer: () => import('./seed/transfer'),
  calibration: () => import('./seed/calibration'),
  monthly: () => import('./seed/monthly'),
  handover: () => import('./seed/handover'),
  audit: () => import('./seed/audit'),
}

export function hasModuleSeed(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(SEED_LOADERS, key)
}

/**
 * 首次进入某模块时按需播种出厂示例数据。
 * 已有数据（用户登记、跨标签页写入、测试/评测注入的 localStorage 夹具）一律不覆盖。
 */
export async function ensureModuleSeed(key: string): Promise<EntryRow[]> {
  const cached = listRows(key)
  if (cached.length > 0) return cached

  const persisted = readRawStore()[key]
  if (Array.isArray(persisted) && persisted.length > 0) {
    saveRows(key, persisted)
    return persisted
  }

  const loader = SEED_LOADERS[key]
  if (!loader) return cached
  const mod = await loader()
  const rows = mod.SEED.map((row) => ({ ...row }))
  saveRows(key, rows)
  return rows
}

/** 恢复某模块的出厂示例数据（resetModule 使用）。 */
export async function resetModuleSeed(key: string): Promise<EntryRow[]> {
  const loader = SEED_LOADERS[key]
  if (!loader) return []
  const mod = await loader()
  const rows = mod.SEED.map((row) => ({ ...row }))
  saveRows(key, rows)
  return rows
}
