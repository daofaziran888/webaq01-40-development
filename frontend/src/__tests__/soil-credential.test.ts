/**
 * 土壤复核凭据链路测试：
 * SO-CERT-51 原读数 + 实际已确认报告号 + 复核事项 → 凭据下载材料；
 * 草稿冲突不得作为正式依据；跨采样编号不得混入；
 * 签收结果唯一落入数据审核待办；旧材料可进入下一步；可凭报告号核验原文件与接件原因。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { saveRows, listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  issueSoilCredential,
  acceptSoilReceipt,
  requestSourceVerification,
  completeReceiptHandover,
  matchReportsForSampling,
  formalReportsForSampling,
  detectReportConflicts,
  verifyByReportNo,
  listReceiptAuditRows,
  credentialToCsv,
  credentialCsvFilename,
  CREDENTIAL_STORE,
  RECEIPT_STORE,
  VERIFY_STORE,
} from '@/domain/soil-credential'

function soilRow(over: Partial<EntryRow> = {}): EntryRow {
  return {
    id: 4,
    status: '已确认',
    pending: false,
    abnormal: false,
    采样编号: 'SO-CERT-51',
    有机质: '26.4 g/kg',
    重金属: '58.2 mg/kg',
    登记编号: 'SO-CERT-51',
    负责人: '林岚',
    生效版本: 'v1.0',
    附注: 'SO-CERT-51 原读数',
    ...over,
  }
}

function labReport(over: Partial<EntryRow> = {}): EntryRow {
  return {
    id: 4,
    status: '已确认',
    pending: false,
    abnormal: false,
    样本编号: 'SO-CERT-51',
    检测指标: '有机质、镉、铅、砷',
    分析方法: 'HJ 615-2011',
    登记编号: 'RPT-SO-CERT-51-01',
    负责人: '周珩',
    生效版本: 'v1.0',
    附注: '第一次签发的明确范围',
    ...over,
  }
}

function otherSampleReport(): EntryRow {
  return labReport({
    id: 5,
    样本编号: 'SO-CERT-52',
    检测指标: '有机质、镉、铅',
    登记编号: 'RPT-SO-CERT-52-01',
    附注: '另一采样编号',
  })
}

function draftConflictReport(): EntryRow {
  return labReport({
    id: 6,
    status: '草稿',
    pending: true,
    abnormal: false,
    检测指标: '有机质、镉（加测汞）',
    分析方法: 'HJ 615-2011；修订方法',
    登记编号: 'RPT-SO-CERT-51-02',
    生效版本: 'v1.1-draft',
    附注: '后来生成的草稿版本，依据范围与首次签发冲突',
  })
}

function setupData(opts: { withDraft?: boolean; withOther?: boolean } = {}) {
  const lab: EntryRow[] = [labReport()]
  if (opts.withOther !== false) lab.push(otherSampleReport())
  if (opts.withDraft) lab.push(draftConflictReport())
  saveRows('soil', [soilRow()])
  saveRows('lab', lab)
  saveRows('audit', [
    { id: 1, status: '草稿', pending: true, abnormal: false, 审核编号: 'AUDI-0001', 审核结论: '样例', 审核日期: '2026-09-01', 登记编号: 'AUDI-0001', 负责人: 'x', 生效版本: 'v1', 附注: '' },
  ])
  saveRows(CREDENTIAL_STORE, [])
  saveRows(RECEIPT_STORE, [])
  saveRows(VERIFY_STORE, [])
}

beforeEach(() => {
  setupData()
})

describe('采样编号精确匹配与正式依据', () => {
  it('完整采样编号匹配，SO-CERT-52 的报告不会混入 SO-CERT-51', () => {
    const matched = matchReportsForSampling('SO-CERT-51')
    const nos = matched.map((r) => String(r['登记编号']))
    expect(nos).toContain('RPT-SO-CERT-51-01')
    expect(nos).not.toContain('RPT-SO-CERT-52-01')
    expect(matchReportsForSampling('SO-CERT-510')).toHaveLength(0)
  })

  it('只有已确认报告是正式依据候选', () => {
    setupData({ withDraft: true })
    const formal = formalReportsForSampling('SO-CERT-51').map((r) => String(r['登记编号']))
    expect(formal).toEqual(['RPT-SO-CERT-51-01'])
    const conflicts = detectReportConflicts('SO-CERT-51', 4)
    expect(conflicts.some((c) => c.reportNo === 'RPT-SO-CERT-51-02' && c.status === '草稿')).toBe(true)
  })

  it('草稿报告不能被签发为凭据正式依据', async () => {
    setupData({ withDraft: true })
    const result = await issueSoilCredential({ soilId: 4, reportId: 6 })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('已确认')
  })
})

describe('制作土壤复核凭据', () => {
  it('凭据按真实采样编号保留原读数、实际报告号与复核事项，并生成可下载文件', async () => {
    const result = await issueSoilCredential({ soilId: 4, reportId: 4 })
    expect(result.ok).toBe(true)
    expect(result.credential).toBeTruthy()
    const cred = result.credential!
    expect(cred.samplingCode).toBe('SO-CERT-51')
    expect(cred.readings['有机质']).toBe('26.4 g/kg')
    expect(cred.readings['重金属']).toBe('58.2 mg/kg')
    expect(cred.basis.reportNo).toBe('RPT-SO-CERT-51-01')
    expect(cred.basis.status).toBe('已确认')
    expect(cred.reviewItems.length).toBeGreaterThanOrEqual(4)
    expect(cred.reviewItems.join('\n')).toContain('SO-CERT-51')
    expect(cred.reviewItems.join('\n')).toContain('RPT-SO-CERT-51-01')
    // 下载文件是结构化 JSON，且包含全部关键信息
    const doc = JSON.parse(result.fileContent!)
    expect(doc['真实采样编号']).toBe('SO-CERT-51')
    expect(doc['原读数']['重金属']).toBe('58.2 mg/kg')
    expect(doc['实际报告号']).toBe('RPT-SO-CERT-51-01')
    expect(Array.isArray(doc['需要复核的事项'])).toBe(true)
    expect(result.filename).toContain('SO-CERT-51')
    expect(result.filename).toContain('RPT-SO-CERT-51-01')

    const csv = credentialToCsv(cred)
    expect(csv).toContain('真实采样编号')
    expect(csv).toContain('SO-CERT-51')
    expect(csv).toContain('26.4 g/kg')
    expect(csv).toContain('RPT-SO-CERT-51-01')
    expect(csv).toContain('需要复核的事项')
    expect(credentialCsvFilename(cred).endsWith('.csv')).toBe(true)
  })

  it('同一凭据重复制作返回首次原文件（幂等）', async () => {
    const first = await issueSoilCredential({ soilId: 4, reportId: 4 })
    const second = await issueSoilCredential({ soilId: 4, reportId: 4, reviewItems: ['试图篡改复核事项'] })
    expect(second.ok).toBe(true)
    expect(second.duplicated).toBe(true)
    expect(second.fileContent).toBe(first.fileContent)
    expect(second.credential!.reviewItems).toEqual(first.credential!.reviewItems)
  })

  it('两页并发制作同一凭据只落一份材料', async () => {
    const [a, b] = await Promise.all([
      issueSoilCredential({ soilId: 4, reportId: 4, operator: '页A' }),
      issueSoilCredential({ soilId: 4, reportId: 4, operator: '页B' }),
    ])
    expect(a.ok && b.ok).toBe(true)
    expect(listRows(CREDENTIAL_STORE)).toHaveLength(1)
    expect(a.duplicated || b.duplicated).toBe(true)
  })

  it('后来加入草稿后，材料显式记录版本冲突但仍以第一次签发报告为依据', async () => {
    setupData({ withDraft: true })
    const result = await issueSoilCredential({ soilId: 4, reportId: 4 })
    expect(result.ok).toBe(true)
    const cred = result.credential!
    expect(cred.basis.reportNo).toBe('RPT-SO-CERT-51-01')
    expect(cred.conflicts).toHaveLength(1)
    expect(cred.conflicts[0].reportNo).toBe('RPT-SO-CERT-51-02')
    expect(cred.conflictNotice).toContain('冲突')
    const doc = JSON.parse(result.fileContent!)
    const versions = doc['并存报告版本'] as Array<{ 报告号: string; 状态: string }>
    expect(versions.some((v) => v['报告号'] === 'RPT-SO-CERT-51-02' && v['状态'] === '草稿')).toBe(true)
    // 另一采样编号报告不出现在凭据任何位置
    expect(result.fileContent).not.toContain('RPT-SO-CERT-52-01')
  })
})

describe('签收唯一性与数据审核待办', () => {
  async function issueOnlyConfirmed() {
    return issueSoilCredential({ soilId: 4, reportId: 4 })
  }

  it('签收产生唯一签收结果与一条数据审核待办，原因随报告号留存', async () => {
    const issued = await issueOnlyConfirmed()
    const accepted = await acceptSoilReceipt({ credentialId: issued.credential!.credentialId, reason: '材料齐全，按首次签发范围接件', receiver: '接件人甲' })
    expect(accepted.ok).toBe(true)
    expect(accepted.duplicated).toBe(false)
    expect(accepted.receipt!.reportNo).toBe('RPT-SO-CERT-51-01')
    expect(accepted.receipt!.reason).toBe('材料齐全，按首次签发范围接件')
    expect(accepted.audit!['审核编号']).toBe('AUDIT-RCV-RPT-SO-CERT-51-01')
    expect(String(accepted.audit!['来源类型'])).toBe('土壤复核凭据')
    expect(accepted.audit!.pending).toBe(true)

    const auditTodos = listReceiptAuditRows()
    expect(auditTodos).toHaveLength(1)
    const verification = verifyByReportNo('RPT-SO-CERT-51-01')
    expect(verification.credential).not.toBeNull()
    expect(verification.receipt!.reason).toBe('材料齐全，按首次签发范围接件')
    expect(verification.credential!.fileContent).toContain('RPT-SO-CERT-51-01')
  })

  it('两页并发/重复签收同一报告号只落一份结果（并发调用合并）', async () => {
    const issued = await issueOnlyConfirmed()
    const cid = issued.credential!.credentialId
    const [a, b] = await Promise.all([
      acceptSoilReceipt({ credentialId: cid, reason: '两页同时签收-原因A', receiver: '甲' }),
      acceptSoilReceipt({ credentialId: cid, reason: '两页同时签收-原因B', receiver: '乙' }),
    ])
    expect(a.ok && b.ok).toBe(true)
    const receiptRows = listRows(RECEIPT_STORE)
    expect(receiptRows).toHaveLength(1)
    const auditTodos = listReceiptAuditRows()
    expect(auditTodos).toHaveLength(1)
    // 两次调用至少一次被识别为重复；最终留存的接件原因只有一份
    const verification = verifyByReportNo('RPT-SO-CERT-51-01')
    expect(verification.receipt).not.toBeNull()
    expect(['两页同时签收-原因A', '两页同时签收-原因B']).toContain(verification.receipt!.reason)
    expect(a.duplicated || b.duplicated).toBe(true)
  })

  it('缺少接件原因拒绝签收', async () => {
    const issued = await issueOnlyConfirmed()
    const result = await acceptSoilReceipt({ credentialId: issued.credential!.credentialId, reason: '   ' })
    expect(result.ok).toBe(false)
    expect(listReceiptAuditRows()).toHaveLength(0)
  })

  it('只要求签发人核实来源时不产生签收结果', async () => {
    setupData({ withDraft: true })
    const issued = await issueSoilCredential({ soilId: 4, reportId: 4 })
    const result = await requestSourceVerification({
      credentialId: issued.credential!.credentialId,
      reason: '草稿版本来源不明，请签发人核实后再接件',
      requester: '接件人',
    })
    expect(result.ok).toBe(true)
    expect(listRows(VERIFY_STORE)).toHaveLength(1)
    expect(listReceiptAuditRows()).toHaveLength(0)
    const verification = verifyByReportNo('RPT-SO-CERT-51-01')
    expect(verification.receipt).toBeNull()
    expect(verification.verifyRequests).toHaveLength(1)
  })
})

describe('数据审核实际接办与旧材料下一步', () => {
  it('仅有一份已确认报告的旧材料，在草稿加入后仍可接办进入下一步，且不混入其他采样报告', async () => {
    // 第一组输入：只有一份已确认报告（SO-CERT-51 的 R1；SO-CERT-52 属于另一采样编号）
    const issued = await issueSoilCredential({ soilId: 4, reportId: 4 })
    const accepted = await acceptSoilReceipt({ credentialId: issued.credential!.credentialId, reason: '接件：按第一次签发范围核验' })
    const auditId = Number(accepted.audit!.id)

    // 后来加入同采样编号的草稿版本（第二组输入）
    saveRows('lab', [labReport(), otherSampleReport(), draftConflictReport()])

    const handover = await completeReceiptHandover(auditId)
    expect(handover.ok).toBe(true)
    expect(handover.audit!['status']).toBe('已确认')
    expect(handover.credential!.status).toBe('已接办')
    expect(handover.nextStep).toContain('下一步')
    const notices = handover.notices?.join('；') ?? ''
    expect(notices).toContain('RPT-SO-CERT-51-02')
    expect(notices).toContain('SO-CERT-51')
    // 旧凭据原文件始终只绑定 R1
    expect(handover.credential!.fileContent).not.toContain('RPT-SO-CERT-52-01')
  })

  it('依据报告被撤回/失去已确认状态时，旧材料不能进入下一步', async () => {
    const issued = await issueSoilCredential({ soilId: 4, reportId: 4 })
    const accepted = await acceptSoilReceipt({ credentialId: issued.credential!.credentialId, reason: '接件' })
    // 签发人撤回第一份报告
    saveRows('lab', [labReport({ status: '已撤回', pending: false, abnormal: true }), otherSampleReport()])
    const result = await completeReceiptHandover(Number(accepted.audit!.id))
    expect(result.ok).toBe(false)
    expect(result.message).toContain('不能进入下一步')
  })
})
