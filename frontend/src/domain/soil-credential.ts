/**
 * 土壤复核凭据：把「土壤原读数 + 实际已确认分析报告号 + 需要复核的事项」
 * 按真实采样编号绑定成一份可下载、可凭报告号核验的复核材料；
 * 实验室接件签收后，唯一的签收结果落到「数据审核」待办。
 *
 * 规则（与业务约定一致）：
 * 1. 只有 status === '已确认' 的分析报告才能作为凭据的正式依据；
 *    草稿 / 待确认报告只作为冲突历史展示，永远不能当作正式依据。
 * 2. 报告与土壤记录按「真实采样编号」完整匹配，其他采样编号的报告不得混入。
 * 3. 同一份报告号只允许一份实际签收结果（跨标签页用 Web Locks + 落盘去重）。
 * 4. 凭据原文件不可变，签收原因与原文件都能凭报告号找回核验。
 */
import { listRows, saveRows, readRawStore, replaceRawStore } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { HEAVY_METAL_THRESHOLD, isSoilHeavyMetalExceeding } from './soil'

export const CREDENTIAL_STORE = 'soilCredential'
export const RECEIPT_STORE = 'soilReceipt'
export const VERIFY_STORE = 'soilVerify'
export const AUDIT_MODULE = 'audit'
export const SOURCE_TAG = '土壤复核凭据'

export const CREDENTIAL_CHANGED_EVENT = 'soil-credential-changed'

export type CredentialStatus = '已签发' | '待来源核实' | '已签收' | '已接办'
export type ReceiptStatus = '已签收'

export interface ConflictReport {
  reportId: number
  reportNo: string
  sampleCode: string
  status: string
  version: string
  indicators: string
  method: string
  reason: string
}

export interface CredentialBasis {
  reportId: number
  reportNo: string
  reportSampleCode: string
  status: string
  indicators: string
  method: string
  version: string
  owner: string
  note: string
}

export interface TimelineEvent {
  at: string
  type: 'issued' | 'verify_requested' | 'source_verified' | 'received' | 'handed_over'
  note: string
}

export interface ReceiptRecord {
  receiptId: string
  credentialId: string
  samplingCode: string
  reportNo: string
  reason: string
  receiver: string
  receivedAt: string
  receivedDate: string
  auditId: number
  auditNo: string
  status: ReceiptStatus
}

export interface VerifyRequestRecord {
  requestId: string
  credentialId: string
  samplingCode: string
  reportNo: string
  reason: string
  requester: string
  requestedAt: string
  status: '待签发人核实' | '已核实'
}

export interface SoilCredentialRecord {
  credentialId: string
  samplingCode: string
  soilId: number
  soilRegistrationNo: string
  /** 原读数：直接来自土壤检测行（有机质、重金属等），制作材料时快照 */
  readings: Record<string, string>
  basis: CredentialBasis
  reviewItems: string[]
  conflicts: ConflictReport[]
  conflictNotice: string
  issuedBy: string
  issuedAt: string
  status: CredentialStatus
  filename: string
  /** 下载的原文件内容（JSON 文本），首次签发后不可变 */
  fileContent: string
  receipt: ReceiptRecord | null
  verifyRequests: VerifyRequestRecord[]
  timeline: TimelineEvent[]
}

export interface IssueCredentialInput {
  soilId?: number
  samplingCode?: string
  reportId?: number
  reportNo?: string
  reviewItems?: string[]
  operator?: string
}

export interface AcceptReceiptInput {
  credentialId?: string
  reportNo?: string
  reason: string
  receiver?: string
}

export interface VerifySourceInput {
  credentialId?: string
  reportNo?: string
  reason: string
  requester?: string
}

export interface CredentialActionResult {
  ok: boolean
  message: string
  duplicated?: boolean
  credential?: SoilCredentialRecord
  receipt?: ReceiptRecord
  audit?: EntryRow
  filename?: string
  fileContent?: string
}

// ---------------------------------------------------------------------------
// 编号与匹配
// ---------------------------------------------------------------------------

/** 业务编号转成可用于 id / 锁键 / 审核编号的安全片段（保留中文与连字符）。 */
export function slugCode(code: unknown): string {
  return String(code ?? '')
    .trim()
    .replace(/[\s/\\:*?"<>|#]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'UNKNOWN'
}

/** 采样编号归一化：去空白、大写，便于真实编号精确比对。 */
export function normalizeSampleCode(code: unknown): string {
  return String(code ?? '').trim().toUpperCase().replace(/\s+/g, '')
}

function isCodeBoundary(ch: string | undefined): boolean {
  return ch === undefined || !/[A-Z0-9]/i.test(ch)
}

/**
 * 按真实采样编号精确关联分析报告。
 * 规则：样本编号与采样编号完全相等，或采样编号作为完整片段出现
 * （前后不是字母/数字，避免 SO-CERT-51 误匹配 SO-CERT-510 之类）。
 * 绝不使用截断前缀匹配，因此 SO-CERT-52 的报告不会混入 SO-CERT-51 的材料。
 */
export function matchReportsForSampling(samplingCode: string, labRows: EntryRow[] = listRows('lab')): EntryRow[] {
  const target = normalizeSampleCode(samplingCode)
  if (!target) return []
  return labRows.filter((row) => {
    const sample = normalizeSampleCode(row['样本编号'])
    if (!sample) return false
    if (sample === target) return true
    let from = sample.indexOf(target)
    while (from >= 0) {
      const before = sample[from - 1]
      const after = sample[from + target.length]
      if (isCodeBoundary(before) && isCodeBoundary(after)) return true
      from = sample.indexOf(target, from + 1)
    }
    return false
  })
}

/** 同一采样编号下状态为「已确认」的报告——唯一可作正式依据的候选。 */
export function formalReportsForSampling(samplingCode: string, labRows: EntryRow[] = listRows('lab')): EntryRow[] {
  return matchReportsForSampling(samplingCode, labRows).filter((row) => String(row.status) === '已确认')
}

function reportNoOf(report: EntryRow): string {
  return String(report['登记编号'] ?? '').trim() || `LAB-${report.id}`
}

function scopeSummary(report: EntryRow): string {
  return [
    `指标「${String(report['检测指标'] ?? '—')}」`,
    `方法「${String(report['分析方法'] ?? '—')}」`,
    `版本「${String(report['生效版本'] ?? '—')}」`,
  ].join('，')
}

/**
 * 检测同一采样编号下与所选首次签发依据并存的其他版本报告，
 * 重点标出草稿 / 待确认报告造成的依据冲突。
 */
export function detectReportConflicts(
  samplingCode: string,
  basisReportId: number,
  labRows: EntryRow[] = listRows('lab'),
): ConflictReport[] {
  return matchReportsForSampling(samplingCode, labRows)
    .filter((row) => Number(row.id) !== Number(basisReportId))
    .map((row) => {
      const status = String(row.status)
      const unconfirmed = status !== '已确认'
      return {
        reportId: Number(row.id),
        reportNo: reportNoOf(row),
        sampleCode: String(row['样本编号'] ?? ''),
        status,
        version: String(row['生效版本'] ?? ''),
        indicators: String(row['检测指标'] ?? ''),
        method: String(row['分析方法'] ?? ''),
        reason: unconfirmed
          ? `该报告为「${status}」版本，与首次签发的已确认报告范围不一致，不能作为正式依据，需签发人核实来源`
          : '同一采样编号下另有已确认版本，需核对是否为重复签发',
      }
    })
    .sort((a, b) => (a.status === '已确认' ? 1 : -1) - (b.status === '已确认' ? 1 : -1))
}

/** 生成需要复核的事项清单（保留原读数与实际报告号，冲突逐条列示）。 */
export function buildReviewItems(soil: EntryRow, basis: EntryRow | null, conflicts: ConflictReport[] = []): string[] {
  const samplingCode = String(soil['采样编号'] ?? '').trim()
  const organic = String(soil['有机质'] ?? '').trim()
  const heavy = String(soil['重金属'] ?? '').trim()
  const items: string[] = []
  items.push(`核对真实采样编号「${samplingCode}」的原读数：有机质=${organic || '—'}，重金属=${heavy || '—'}，与土壤原始登记一致`)
  if (basis) {
    items.push(
      `核对实际报告号「${reportNoOf(basis)}」（样本编号=${String(basis['样本编号'] ?? samplingCode)}）的明确范围：${scopeSummary(basis)}，签发状态=已确认`,
    )
  } else {
    items.push('尚未选定已确认分析报告，需先绑定实际报告号后再签发复核凭据')
  }
  const heavyValue = parseFloat(heavy)
  if (!Number.isNaN(heavyValue)) {
    items.push(
      isSoilHeavyMetalExceeding(soil)
        ? `重金属读数 ${heavyValue} 超过管控阈值 ${HEAVY_METAL_THRESHOLD}，需复核超标判定、单位与复测记录`
        : `重金属读数 ${heavyValue} 未超过管控阈值 ${HEAVY_METAL_THRESHOLD}，需复核计算口径与单位`,
    )
  }
  for (const conflict of conflicts) {
    items.push(
      `版本冲突复核：报告号「${conflict.reportNo}」当前为「${conflict.status}」（${conflict.version || '无版本号'}；${conflict.indicators || '未填指标'}），${conflict.reason}`,
    )
  }
  items.push(`隔离性复核：本材料仅绑定采样编号「${samplingCode}」及其匹配报告，其他采样编号（如 SO-CERT-52）的报告不得并入`)
  items.push('复核结论需由数据审核接件人签收确认；发现来源不一致时退回签发人核实，不得将草稿报告作为依据')
  return items
}

// ---------------------------------------------------------------------------
// 凭据文档（下载原文件）
// ---------------------------------------------------------------------------

/** 构造下载文件的正文：结构化 JSON，中文字段名，Playwright/人工均可直接核验。 */
export function buildCredentialDocument(cred: SoilCredentialRecord): Record<string, unknown> {
  return {
    凭据类型: '土壤复核凭据',
    凭据编号: cred.credentialId,
    真实采样编号: cred.samplingCode,
    土壤登记编号: cred.soilRegistrationNo,
    原读数: { ...cred.readings },
    实际报告号: cred.basis.reportNo,
    报告样本编号: cred.basis.reportSampleCode,
    正式依据状态: cred.basis.status,
    报告明确范围: {
      检测指标: cred.basis.indicators,
      分析方法: cred.basis.method,
      生效版本: cred.basis.version,
      负责人: cred.basis.owner,
      附注: cred.basis.note,
    },
    需要复核的事项: cred.reviewItems,
    依据冲突提示: cred.conflictNotice || '同一采样编号下未发现其他版本报告',
    并存报告版本: cred.conflicts.map((c) => ({
      报告号: c.reportNo,
      状态: c.status,
      版本: c.version,
      检测指标: c.indicators,
      分析方法: c.method,
      说明: c.reason,
    })),
    签发人: cred.issuedBy,
    签发时间: cred.issuedAt,
    材料状态: cred.status,
    签收结果: cred.receipt
      ? {
          签收编号: cred.receipt.receiptId,
          接件人: cred.receipt.receiver,
          接件原因: cred.receipt.reason,
          签收时间: cred.receipt.receivedAt,
          数据审核编号: cred.receipt.auditNo,
        }
      : null,
  }
}

function serializeDocument(cred: SoilCredentialRecord): string {
  return `${JSON.stringify(buildCredentialDocument(cred), null, 2)}\n`
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

/** 凭据的 CSV 清单（与工作台既有导出约定一致）：一行一份凭据，关键列齐全。 */
export function credentialToCsv(cred: SoilCredentialRecord): string {
  const headers = [
    '凭据编号', '真实采样编号', '土壤登记编号', '有机质原读数', '重金属原读数', '其他原读数',
    '实际报告号', '报告样本编号', '正式依据状态', '检测指标', '分析方法', '生效版本', '报告负责人',
    '需要复核的事项', '并存/冲突报告', '签发人', '签发时间', '材料状态',
  ]
  const otherReadings = Object.entries(cred.readings)
    .filter(([key]) => key !== '有机质' && key !== '重金属')
    .map(([key, value]) => `${key}=${value}`)
    .join('；')
  const row = [
    cred.credentialId,
    cred.samplingCode,
    cred.soilRegistrationNo,
    cred.readings['有机质'] ?? '',
    cred.readings['重金属'] ?? '',
    otherReadings,
    cred.basis.reportNo,
    cred.basis.reportSampleCode,
    cred.basis.status,
    cred.basis.indicators,
    cred.basis.method,
    cred.basis.version,
    cred.basis.owner,
    cred.reviewItems.join('；'),
    cred.conflicts.map((c) => `${c.reportNo}（${c.status}）`).join('；'),
    cred.issuedBy,
    cred.issuedAt,
    cred.status,
  ]
  return `\uFEFF${headers.map(csvCell).join(',')}\n${row.map(csvCell).join(',')}\n`
}

export function credentialCsvFilename(cred: SoilCredentialRecord): string {
  return `土壤复核凭据清单_${slugCode(cred.samplingCode)}_${slugCode(cred.basis.reportNo)}.csv`
}

// ---------------------------------------------------------------------------
// 存储行适配
// ---------------------------------------------------------------------------

function nowIso(): string {
  return new Date().toISOString()
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

function nextId(rows: EntryRow[]): number {
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

function credentialToRow(cred: SoilCredentialRecord): EntryRow {
  return {
    id: Number(cred.credentialId.match(/(\d+)$/)?.[1] ?? 0) || Date.now() % 1_000_000,
    status: cred.status,
    pending: cred.status === '已签发' || cred.status === '待来源核实',
    abnormal: cred.conflicts.some((c) => c.status !== '已确认'),
    凭据ID: cred.credentialId,
    采样编号: cred.samplingCode,
    报告号: cred.basis.reportNo,
    材料状态: cred.status,
    签发时间: cred.issuedAt,
    payload: JSON.stringify(cred),
  }
}

function rowToCredential(row: EntryRow): SoilCredentialRecord | null {
  const raw = row['payload']
  if (typeof raw !== 'string' || !raw) return null
  try {
    return JSON.parse(raw) as SoilCredentialRecord
  } catch {
    return null
  }
}

function receiptToRow(receipt: ReceiptRecord): EntryRow {
  return {
    id: Number(receipt.receiptId.match(/(\d+)$/)?.[1] ?? 0) || Date.now() % 1_000_000,
    status: receipt.status,
    pending: false,
    abnormal: false,
    签收编号: receipt.receiptId,
    凭据ID: receipt.credentialId,
    采样编号: receipt.samplingCode,
    报告号: receipt.reportNo,
    接件原因: receipt.reason,
    接件人: receipt.receiver,
    签收时间: receipt.receivedAt,
    数据审核编号: receipt.auditNo,
    payload: JSON.stringify(receipt),
  }
}

function verifyToRow(req: VerifyRequestRecord): EntryRow {
  return {
    id: Number(req.requestId.match(/(\d+)$/)?.[1] ?? 0) || Date.now() % 1_000_000,
    status: req.status,
    pending: req.status === '待签发人核实',
    abnormal: false,
    核实请求编号: req.requestId,
    凭据ID: req.credentialId,
    采样编号: req.samplingCode,
    报告号: req.reportNo,
    核实说明: req.reason,
    请求人: req.requester,
    请求时间: req.requestedAt,
    payload: JSON.stringify(req),
  }
}

export function emitCredentialChanged(): void {
  if (typeof window === 'undefined') return
  try {
    window.dispatchEvent(new CustomEvent(CREDENTIAL_CHANGED_EVENT))
  } catch {
    // jsdom / 旧环境没有 CustomEvent 时忽略
  }
}

/** 跨标签页临界区锁：优先 Web Locks（Chromium 支持），否则退化为页内串行。 */
async function withReportLock<T>(lockKey: string, task: () => T | Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: Navigator }).navigator?.locks
  if (locks && typeof locks.request === 'function') {
    return locks.request(`enviro-soil-credential:${lockKey}`, { mode: 'exclusive' }, async () => task())
  }
  return task()
}

// ---------------------------------------------------------------------------
// 制作 / 签发复核凭据
// ---------------------------------------------------------------------------

function findSoilRow(input: IssueCredentialInput, soilRows: EntryRow[]): EntryRow | null {
  if (input.soilId !== undefined && input.soilId !== null && `${input.soilId}` !== '') {
    const byId = soilRows.find((row) => Number(row.id) === Number(input.soilId))
    if (byId) return byId
  }
  if (input.samplingCode) {
    const target = normalizeSampleCode(input.samplingCode)
    return soilRows.find((row) => normalizeSampleCode(row['采样编号']) === target) ?? null
  }
  return null
}

function findBasisReport(input: IssueCredentialInput, samplingCode: string, labRows: EntryRow[]): EntryRow | null {
  const matched = matchReportsForSampling(samplingCode, labRows)
  if (input.reportId !== undefined && input.reportId !== null && `${input.reportId}` !== '') {
    return matched.find((row) => Number(row.id) === Number(input.reportId)) ?? null
  }
  if (input.reportNo) {
    const wanted = input.reportNo.trim()
    const target = slugCode(wanted)
    return matched.find((row) => slugCode(reportNoOf(row)) === target || String(row['登记编号'] ?? '').trim() === wanted) ?? null
  }
  // 默认取第一份已确认报告（即第一次签发的明确依据）
  return formalReportsForSampling(samplingCode, labRows)[0] ?? null
}

/**
 * 制作并签发土壤复核凭据（幂等：同一采样编号 + 同一实际报告号只生成一份原文件）。
 * 非已确认报告一律拒绝作为正式依据；跨采样编号匹配失败也拒绝。
 */
export async function issueSoilCredential(input: IssueCredentialInput): Promise<CredentialActionResult> {
  const lockKey = `issue:${slugCode(input.samplingCode || String(input.soilId ?? ''))}:${slugCode(input.reportNo || String(input.reportId ?? ''))}`
  return withReportLock(lockKey, () => {
    const soilRows = listRows('soil')
    const soil = findSoilRow(input, soilRows)
    if (!soil) return { ok: false, message: '没有找到对应的土壤检测记录，请先选择真实采样编号行' }
    const samplingCode = String(soil['采样编号'] ?? '').trim()
    if (!samplingCode) return { ok: false, message: '土壤检测行缺少真实采样编号，无法绑定复核凭据' }

    const labRows = listRows('lab')
    const report = findBasisReport(input, samplingCode, labRows)
    if (!report) {
      return { ok: false, message: `采样编号「${samplingCode}」没有关联的分析报告，无法确认原测量依据` }
    }
    if (String(report.status) !== '已确认') {
      return {
        ok: false,
        message: `报告号「${reportNoOf(report)}」当前状态为「${String(report.status)}」，只有已确认报告才能作为复核凭据的正式依据（草稿/待确认报告不能签发）`,
      }
    }
    if (!matchReportsForSampling(samplingCode, labRows).some((row) => Number(row.id) === Number(report.id))) {
      return { ok: false, message: '所选报告的样本编号与真实采样编号不匹配，已阻止其他采样编号报告混入' }
    }

    const reportNo = reportNoOf(report)
    const credentialId = `CRED-${slugCode(samplingCode)}-${slugCode(reportNo)}`

    // 幂等：已签发过的同一凭据直接返回不可变原文件（并发两页也只会落一份）
    const existingRow = listRows(CREDENTIAL_STORE).find((row) => String(row['凭据ID']) === credentialId)
    if (existingRow) {
      const existing = rowToCredential(existingRow)
      if (existing) {
        return {
          ok: true,
          duplicated: true,
          message: `复核凭据已存在（${credentialId}），返回首次签发的原文件`,
          credential: existing,
          filename: existing.filename,
          fileContent: existing.fileContent,
        }
      }
    }

    const conflicts = detectReportConflicts(samplingCode, Number(report.id), labRows)
    const reviewItems = input.reviewItems?.map((item) => item.trim()).filter(Boolean)
      ?? buildReviewItems(soil, report, conflicts)
    const conflictNotice = conflicts.length
      ? `同一采样编号下检测到 ${conflicts.length} 份其他版本报告（含未确认草稿），依据范围存在冲突；本凭据仅以已确认报告「${reportNo}」为正式依据，其余版本仅供历史核查`
      : ''

    const readings: Record<string, string> = {}
    for (const field of ['有机质', '重金属']) {
      if (soil[field] !== undefined) readings[field] = String(soil[field])
    }
    // 保留土壤行上可能存在的其他读数类字段
    for (const [key, value] of Object.entries(soil)) {
      if (['id', 'status', 'pending', 'abnormal', '采样编号', '登记编号', '负责人', '生效版本', '附注'].includes(key)) continue
      if (value !== undefined && value !== '') readings[key] = String(value)
    }

    const issuedAt = nowIso()
    const cred: SoilCredentialRecord = {
      credentialId,
      samplingCode,
      soilId: Number(soil.id),
      soilRegistrationNo: String(soil['登记编号'] ?? samplingCode),
      readings,
      basis: {
        reportId: Number(report.id),
        reportNo,
        reportSampleCode: String(report['样本编号'] ?? samplingCode),
        status: '已确认',
        indicators: String(report['检测指标'] ?? ''),
        method: String(report['分析方法'] ?? ''),
        version: String(report['生效版本'] ?? ''),
        owner: String(report['负责人'] ?? ''),
        note: String(report['附注'] ?? ''),
      },
      reviewItems,
      conflicts,
      conflictNotice,
      issuedBy: input.operator?.trim() || String(report['负责人'] || soil['负责人'] || '检测签发人'),
      issuedAt,
      status: '已签发',
      filename: `土壤复核凭据_${slugCode(samplingCode)}_${slugCode(reportNo)}.json`,
      fileContent: '',
      receipt: null,
      verifyRequests: [],
      timeline: [{ at: issuedAt, type: 'issued', note: `按已确认报告「${reportNo}」首次签发复核凭据，绑定采样编号「${samplingCode}」` }],
    }
    cred.fileContent = serializeDocument(cred)

    const rows = listRows(CREDENTIAL_STORE)
    saveRows(CREDENTIAL_STORE, [...rows, credentialToRow(cred)])
    emitCredentialChanged()
    return {
      ok: true,
      message: `已制作土壤复核凭据 ${credentialId}，正式依据为已确认报告「${reportNo}」`,
      credential: cred,
      filename: cred.filename,
      fileContent: cred.fileContent,
    }
  })
}

// ---------------------------------------------------------------------------
// 查询 / 凭报告号核验
// ---------------------------------------------------------------------------

export function listCredentials(): SoilCredentialRecord[] {
  return listRows(CREDENTIAL_STORE)
    .map(rowToCredential)
    .filter((cred): cred is SoilCredentialRecord => cred !== null)
    .sort((a, b) => a.issuedAt.localeCompare(b.issuedAt))
}

export function listReceipts(): ReceiptRecord[] {
  return listRows(RECEIPT_STORE)
    .map((row) => {
      const raw = row['payload']
      if (typeof raw !== 'string') return null
      try { return JSON.parse(raw) as ReceiptRecord } catch { return null }
    })
    .filter((r): r is ReceiptRecord => r !== null)
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
}

export function listVerifyRequests(): VerifyRequestRecord[] {
  return listRows(VERIFY_STORE)
    .map((row) => {
      const raw = row['payload']
      if (typeof raw !== 'string') return null
      try { return JSON.parse(raw) as VerifyRequestRecord } catch { return null }
    })
    .filter((r): r is VerifyRequestRecord => r !== null)
}

export function getCredentialByReportNo(reportNo: string): SoilCredentialRecord | null {
  const target = slugCode(reportNo)
  return listCredentials().find((cred) => slugCode(cred.basis.reportNo) === target || cred.basis.reportNo === reportNo.trim()) ?? null
}

export function getReceiptByReportNo(reportNo: string): ReceiptRecord | null {
  const target = slugCode(reportNo)
  return listReceipts().find((r) => slugCode(r.reportNo) === target || r.reportNo === reportNo.trim()) ?? null
}

/** 数据审核中由土壤复核凭据签收产生的待办行。 */
export function listReceiptAuditRows(auditRows: EntryRow[] = listRows(AUDIT_MODULE)): EntryRow[] {
  return auditRows.filter((row) => String(row['来源类型'] ?? '') === SOURCE_TAG || String(row['审核编号'] ?? '').startsWith('AUDIT-RCV-'))
}

export interface ReportNoVerification {
  reportNo: string
  credential: SoilCredentialRecord | null
  receipt: ReceiptRecord | null
  verifyRequests: VerifyRequestRecord[]
  auditRows: EntryRow[]
}

/** 凭报告号核验：原凭据文件、接件原因、审核待办、核实请求一并返回。 */
export function verifyByReportNo(reportNo: string): ReportNoVerification {
  const target = slugCode(reportNo)
  const credential = getCredentialByReportNo(reportNo)
  const receipt = getReceiptByReportNo(reportNo)
  const verifyRequests = listVerifyRequests().filter(
    (req) => slugCode(req.reportNo) === target || req.reportNo === reportNo.trim(),
  )
  const auditRows = listReceiptAuditRows().filter(
    (row) => slugCode(String(row['报告号'] ?? '')) === target || String(row['报告号'] ?? '') === reportNo.trim(),
  )
  return { reportNo: reportNo.trim(), credential, receipt, verifyRequests, auditRows }
}

// ---------------------------------------------------------------------------
// 接件签收：唯一签收结果落到数据审核待办
// ---------------------------------------------------------------------------

/**
 * 实验室接件签收。以报告号为去重键，跨标签页临界区 + 落盘复查，
 * 保证两页并发登记 / 签收时只产生一份签收结果和一条数据审核待办。
 */
export async function acceptSoilReceipt(input: AcceptReceiptInput): Promise<CredentialActionResult> {
  const reason = input.reason.trim()
  if (!reason) return { ok: false, message: '请填写接件原因后再签收' }
  const receiver = input.receiver?.trim() || '实验室接件人'

  return withReportLock(`receipt:${slugCode(input.reportNo || input.credentialId || '')}`, () => {
    // 临界区内直接读最新整库，避免其他标签页刚写入的签收 / 审核行被本页缓存覆盖
    const store = readRawStore()
    const credentialRows = store[CREDENTIAL_STORE] ?? []
    const receiptRows = store[RECEIPT_STORE] ?? []
    const auditRows = store[AUDIT_MODULE] ?? []

    const credentialRow = input.credentialId
      ? credentialRows.find((row) => String(row['凭据ID']) === input.credentialId)
      : credentialRows.find((row) => slugCode(String(row['报告号'] ?? '')) === slugCode(input.reportNo ?? ''))
    const credential = credentialRow ? rowToCredential(credentialRow) : null
    if (!credential) {
      return { ok: false, message: '未找到对应的土壤复核凭据，请先在土壤检测页制作材料' }
    }
    const reportNo = credential.basis.reportNo

    // 落盘去重：同一报告号已有签收结果 → 不重复生成
    const existingReceiptRow = receiptRows.find((row) => String(row['报告号'] ?? '') === reportNo)
    if (existingReceiptRow) {
      const existingReceipt = (() => {
        try { return JSON.parse(String(existingReceiptRow['payload'] || '{}')) as ReceiptRecord } catch { return null }
      })()
      const existingAudit = auditRows.find((row) => String(row['审核编号']) === `AUDIT-RCV-${slugCode(reportNo)}`)
      return {
        ok: true,
        duplicated: true,
        message: `报告号「${reportNo}」已有一份实际签收结果（${existingReceipt?.auditNo ?? ''}），并发请求已合并，未重复落盘`,
        credential,
        receipt: existingReceipt ?? undefined,
        audit: existingAudit,
      }
    }

    // 签收前再次校验正式依据仍为已确认且采样编号一致
    const labRows = store['lab'] ?? []
    const basisStillConfirmed = labRows.some(
      (row) => Number(row.id) === credential.basis.reportId && String(row.status) === '已确认',
    )
    if (!basisStillConfirmed) {
      return { ok: false, message: `凭据依据报告「${reportNo}」当前已不是已确认状态，不能签收；请签发人重新确认来源` }
    }

    const receivedAt = nowIso()
    const auditNo = `AUDIT-RCV-${slugCode(reportNo)}`
    const receiptId = `RCV-${slugCode(reportNo)}`
    const auditId = nextId(auditRows)
    const receipt: ReceiptRecord = {
      receiptId,
      credentialId: credential.credentialId,
      samplingCode: credential.samplingCode,
      reportNo,
      reason,
      receiver,
      receivedAt,
      receivedDate: receivedAt.slice(0, 10),
      auditId,
      auditNo,
      status: '已签收',
    }

    const auditRow: EntryRow = {
      id: auditId,
      status: '待确认',
      pending: true,
      abnormal: false,
      审核编号: auditNo,
      审核结论: '土壤复核凭据签收待接办',
      审核日期: today(),
      登记编号: receiptId,
      负责人: receiver,
      生效版本: credential.basis.version || 'v1.0',
      附注: `土壤复核凭据签收｜真实采样编号=${credential.samplingCode}｜实际报告号=${reportNo}｜凭据编号=${credential.credentialId}｜接件原因=${reason}`,
      来源类型: SOURCE_TAG,
      凭据ID: credential.credentialId,
      采样编号: credential.samplingCode,
      报告号: reportNo,
      接件原因: reason,
      接件人: receiver,
      签收时间: receivedAt,
      签收状态: '已签收待接办',
      receiptId,
    }

    const updatedCredential: SoilCredentialRecord = {
      ...credential,
      status: '已签收',
      receipt,
      timeline: [
        ...credential.timeline,
        { at: receivedAt, type: 'received', note: `接件人「${receiver}」凭报告号「${reportNo}」签收，原因：${reason}` },
      ],
    }

    // credentialToRow 会派生 id，更新时保留原存储行的数字 id，避免行键漂移
    const preservedCredentialRow: EntryRow = { ...credentialRow!, ...credentialToRow(updatedCredential), id: Number(credentialRow!.id) }
    const finalCredentialRows = credentialRows.map((row) => (row === credentialRow ? preservedCredentialRow : row))

    const nextStore: Record<string, EntryRow[]> = {
      ...store,
      [CREDENTIAL_STORE]: finalCredentialRows,
      [RECEIPT_STORE]: [...receiptRows, receiptToRow(receipt)],
      [AUDIT_MODULE]: [...auditRows, auditRow],
    }
    replaceRawStore(nextStore)
    emitCredentialChanged()

    return {
      ok: true,
      duplicated: false,
      message: `签收成功：报告号「${reportNo}」的实际签收结果已落入数据审核待办（${auditNo}），接件原因已随报告号留存`,
      credential: updatedCredential,
      receipt,
      audit: auditRow,
    }
  })
}

// ---------------------------------------------------------------------------
// 只查历史 / 要求签发人核实来源（不产生签收结果）
// ---------------------------------------------------------------------------

export async function requestSourceVerification(input: VerifySourceInput): Promise<CredentialActionResult> {
  const reason = input.reason.trim()
  if (!reason) return { ok: false, message: '请填写需要签发人核实的来源问题' }
  const requester = input.requester?.trim() || '数据审核接件人'

  return withReportLock(`verify:${slugCode(input.reportNo || input.credentialId || '')}`, () => {
    const store = readRawStore()
    const credentialRows = store[CREDENTIAL_STORE] ?? []
    const verifyRows = store[VERIFY_STORE] ?? []

    const credentialRow = input.credentialId
      ? credentialRows.find((row) => String(row['凭据ID']) === input.credentialId)
      : credentialRows.find((row) => slugCode(String(row['报告号'] ?? '')) === slugCode(input.reportNo ?? ''))
    const credential = credentialRow ? rowToCredential(credentialRow) : null
    if (!credential) return { ok: false, message: '未找到对应的土壤复核凭据' }

    const pending = credential.verifyRequests.find((req) => req.status === '待签发人核实')
    if (pending) {
      return { ok: true, duplicated: true, message: `已存在待签发人核实请求（${pending.requestId}），请等待来源核实结果后再接件`, credential }
    }

    const requestedAt = nowIso()
    const request: VerifyRequestRecord = {
      requestId: `VRF-${slugCode(credential.basis.reportNo)}-${verifyRows.length + 1}`,
      credentialId: credential.credentialId,
      samplingCode: credential.samplingCode,
      reportNo: credential.basis.reportNo,
      reason,
      requester,
      requestedAt,
      status: '待签发人核实',
    }
    const updated: SoilCredentialRecord = {
      ...credential,
      status: credential.status === '已签收' ? credential.status : '待来源核实',
      verifyRequests: [...credential.verifyRequests, request],
      timeline: [
        ...credential.timeline,
        { at: requestedAt, type: 'verify_requested', note: `接件人要求签发人核实来源：${reason}` },
      ],
    }
    const preservedRow: EntryRow = { ...credentialRow!, ...credentialToRow(updated), id: Number(credentialRow!.id) }
    const nextStore: Record<string, EntryRow[]> = {
      ...store,
      [CREDENTIAL_STORE]: credentialRows.map((row) => (row === credentialRow ? preservedRow : row)),
      [VERIFY_STORE]: [...verifyRows, verifyToRow(request)],
    }
    replaceRawStore(nextStore)
    emitCredentialChanged()
    return { ok: true, message: `已要求签发人核实报告号「${credential.basis.reportNo}」的来源；在核实完成前不会签收，草稿报告不会被当作正式依据`, credential: updated }
  })
}

// ---------------------------------------------------------------------------
// 数据审核实际接办：旧材料能否进入下一步
// ---------------------------------------------------------------------------

export interface HandoverResult extends CredentialActionResult {
  nextStep?: string
  notices?: string[]
}

/**
 * 数据审核对签收待办执行实际接办（核验通过 → 旧材料进入下一步）。
 * 关键校验：凭据绑定的第一份已确认报告仍为已确认、且仍与真实采样编号匹配；
 * 后来的草稿冲突不阻断——接件人本就可以按第一次签发的明确范围继续核验。
 */
export async function completeReceiptHandover(auditId: number): Promise<HandoverResult> {
  return withReportLock(`handover:${auditId}`, () => {
    const store = readRawStore()
    const auditRows = store[AUDIT_MODULE] ?? []
    const auditIndex = auditRows.findIndex((row) => Number(row.id) === Number(auditId))
    if (auditIndex < 0) return { ok: false, message: `没有找到审核待办 #${auditId}` }
    const auditRow = auditRows[auditIndex]
    if (String(auditRow['来源类型'] ?? '') !== SOURCE_TAG) {
      return { ok: false, message: '该审核记录不是土壤复核签收待办' }
    }

    const credentialId = String(auditRow['凭据ID'] ?? '')
    const reportNo = String(auditRow['报告号'] ?? '')
    const samplingCode = String(auditRow['采样编号'] ?? '')
    const credentialRow = (store[CREDENTIAL_STORE] ?? []).find((row) => String(row['凭据ID']) === credentialId)
    const credential = credentialRow ? rowToCredential(credentialRow) : null
    if (!credential) return { ok: false, message: `审核待办关联的凭据 ${credentialId} 已不存在，旧材料无法进入下一步` }

    const labRows = store['lab'] ?? []
    const basis = labRows.find((row) => Number(row.id) === credential.basis.reportId)
    const notices: string[] = []
    if (!basis || String(basis.status) !== '已确认') {
      return {
        ok: false,
        message: `旧材料依据报告「${credential.basis.reportNo}」已不是已确认状态，不能进入下一步；请签发人重新签发后再办`,
      }
    }
    if (!matchReportsForSampling(credential.samplingCode, labRows).some((row) => Number(row.id) === Number(basis.id))) {
      return { ok: false, message: '旧材料报告与真实采样编号的绑定关系失效，已阻止进入下一步' }
    }
    // 冲突以当前最新报告版本实时计算：材料签发后才加入的草稿也要在接办时被看见，
    // 但它永远不会替换第一次签发的已确认依据。
    const liveConflicts = detectReportConflicts(credential.samplingCode, credential.basis.reportId, labRows)
    const draftConflicts = liveConflicts.filter((c) => c.status !== '已确认')
    if (draftConflicts.length > 0) {
      notices.push(
        `存在后来加入的未确认版本（${draftConflicts.map((c) => `${c.reportNo}/${c.status}`).join('、')}），已按第一次签发的已确认报告「${credential.basis.reportNo}」范围核验，草稿未作为依据`,
      )
    }
    const matchedNos = matchReportsForSampling(credential.samplingCode, labRows).map((row) => reportNoOf(row))
    notices.push(`隔离复核通过：材料仅绑定采样编号「${credential.samplingCode}」的报告（${matchedNos.join('、')}），其他采样编号报告未混入`)

    const at = nowIso()
    const updatedAudit: EntryRow = {
      ...auditRow,
      status: '已确认',
      pending: false,
      abnormal: false,
      审核结论: '接办通过-旧复核材料进入下一步',
      签收状态: '已接办',
      接办时间: at,
    }
    const updatedCredential: SoilCredentialRecord = {
      ...credential,
      status: '已接办',
      // 刷新冲突视图，但 fileContent（首次签发的原文件）保持不变
      conflicts: liveConflicts,
      conflictNotice: draftConflicts.length
        ? `同一采样编号下检测到 ${draftConflicts.length} 份后续未确认版本，接办时仍以首次签发报告「${credential.basis.reportNo}」为正式依据`
        : credential.conflictNotice,
      timeline: [...credential.timeline, { at, type: 'handed_over', note: `数据审核接办通过，旧材料凭报告号「${reportNo}」进入下一步` }],
    }
    const preservedCredRow: EntryRow = credentialRow
      ? { ...credentialRow, ...credentialToRow(updatedCredential), id: Number(credentialRow.id) }
      : credentialToRow(updatedCredential)

    const nextStore: Record<string, EntryRow[]> = {
      ...store,
      [AUDIT_MODULE]: auditRows.map((row, i) => (i === auditIndex ? updatedAudit : row)),
      [CREDENTIAL_STORE]: (store[CREDENTIAL_STORE] ?? []).map((row) =>
        String(row['凭据ID']) === credentialId ? preservedCredRow : row,
      ),
    }
    replaceRawStore(nextStore)
    emitCredentialChanged()

    return {
      ok: true,
      message: `数据审核已实际接办：旧材料（采样编号「${samplingCode}」、报告号「${reportNo}」）依据有效，已进入下一步`,
      credential: updatedCredential,
      audit: updatedAudit,
      nextStep: '原材料核验与复核归档（下一步：按首次签发范围完成实验室复核）',
      notices,
    }
  })
}
