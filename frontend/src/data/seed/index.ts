import type { EntryRow } from '../types'

import { SEED as stationSeed } from './station'
import { SEED as waterSeed } from './water'
import { SEED as noiseSeed } from './noise'
import { SEED as airSeed } from './air'
import { SEED as soilSeed } from './soil'
import { SEED as patrolSeed } from './patrol'
import { SEED as deviceSeed } from './device'
import { SEED as labSeed } from './lab'
import { SEED as photoSeed } from './photo'
import { SEED as flowSeed } from './flow'
import { SEED as planktonSeed } from './plankton'
import { SEED as sedimentSeed } from './sediment'
import { SEED as alertSeed } from './alert'
import { SEED as transferSeed } from './transfer'
import { SEED as calibrationSeed } from './calibration'
import { SEED as monthlySeed } from './monthly'
import { SEED as handoverSeed } from './handover'
import { SEED as auditSeed } from './audit'

// 全量种子聚合：供测试重置与「恢复示例数据」使用；应用首屏按模块按需加载。
export const SEED_ROWS: Record<string, EntryRow[]> = {
  station: stationSeed,
  water: waterSeed,
  noise: noiseSeed,
  air: airSeed,
  soil: soilSeed,
  patrol: patrolSeed,
  device: deviceSeed,
  lab: labSeed,
  photo: photoSeed,
  flow: flowSeed,
  plankton: planktonSeed,
  sediment: sedimentSeed,
  alert: alertSeed,
  transfer: transferSeed,
  calibration: calibrationSeed,
  monthly: monthlySeed,
  handover: handoverSeed,
  audit: auditSeed,
}
