<template>
  <div class="modal-backdrop soil-cred-backdrop" data-testid="soil-credential-dialog" @click.self="emit('close')">
    <div class="modal soil-cred-modal" role="dialog" aria-modal="true" aria-label="土壤复核凭据下载">
      <header class="cred-head">
        <div>
          <h3>土壤复核凭据下载</h3>
          <p class="cred-sub">按真实采样编号绑定原读数、实际报告号与需要复核的事项；只有「已确认」报告可作为正式依据。</p>
        </div>
        <button class="btn ghost" type="button" data-testid="credential-close" @click="emit('close')">关闭</button>
      </header>

      <div class="cred-body">
        <label class="cred-field">
          <span>真实采样编号（土壤检测行）</span>
          <select v-model="soilId" class="cred-select" data-testid="credential-soil-select">
            <option v-for="row in soilRows" :key="String(row.id)" :value="Number(row.id)">
              {{ row['采样编号'] }}（{{ row.status }}）
            </option>
          </select>
        </label>

        <section v-if="soilRow" class="cred-readings" data-testid="credential-readings">
          <h4>原读数（制作材料时快照）</h4>
          <table class="data-table compact">
            <tbody>
              <tr v-for="(value, key) in readingEntries" :key="key">
                <th>{{ key }}</th>
                <td data-testid="credential-reading-value">{{ value }}</td>
              </tr>
            </tbody>
          </table>
        </section>

        <section class="cred-reports">
          <h4>选择已确认的分析报告作为签发依据</h4>
          <p v-if="!reports.length" class="cred-warn">
            该采样编号下没有关联分析报告，请先在「分析报告」模块登记并生成已确认报告。
          </p>
          <div
            v-for="report in reports"
            :key="String(report.id)"
            class="report-card"
            :class="{ 'is-basis': Number(selectedReportId) === Number(report.id), 'is-locked': report.status !== '已确认' }"
          >
            <label class="report-option">
              <input
                type="radio"
                name="basis-report"
                :value="Number(report.id)"
                :data-testid="`credential-report-${report.id}`"
                :disabled="report.status !== '已确认'"
                v-model="selectedReportId"
              />
              <span class="report-main">
                <span class="report-title">
                  报告号：<strong>{{ reportNo(report) }}</strong>
                  <span class="status-badge" :data-status="report.status">{{ report.status }}</span>
                </span>
                <span class="report-meta">样本编号：{{ report['样本编号'] || '—' }}　|　指标：{{ report['检测指标'] || '—' }}　|　方法：{{ report['分析方法'] || '—' }}</span>
                <span class="report-meta">版本：{{ report['生效版本'] || '—' }}　|　负责人：{{ report['负责人'] || '—' }}</span>
                <span v-if="report.status !== '已确认'" class="cred-warn inline">
                  {{ report.status }}报告不能作为正式依据；若与首次签发版本冲突，仅供历史核查，需签发人核实来源。
                </span>
              </span>
            </label>
          </div>
        </section>

        <div v-if="conflicts.length" class="conflict-banner" data-testid="credential-conflict">
          <strong>两个版本的依据发生冲突：</strong>
          同一采样编号下另有 {{ conflicts.length }} 份报告（{{ conflicts.map((c) => `${c.reportNo}·${c.status}`).join('；') }}）。
          本凭据只以所选的第一份已确认报告为明确范围；草稿 / 待确认报告不会被当作正式依据。
        </div>

        <label class="cred-field">
          <span>需要复核的事项（每行一条，可调整）</span>
          <textarea
            v-model="reviewText"
            rows="7"
            class="cred-textarea"
            data-testid="credential-review-items"
          ></textarea>
          <button class="btn ghost small" type="button" @click="resetReviewItems">恢复按数据生成的复核事项</button>
        </label>

        <div class="cred-actions">
          <button
            class="btn primary"
            type="button"
            data-testid="credential-issue-download"
            :disabled="busy || !selectedReportId"
            @click="issueAndDownload"
          >
            {{ busy ? '正在制作…' : '制作材料并下载复核凭据' }}
          </button>
          <button
            v-if="currentCredential"
            class="btn"
            type="button"
            data-testid="credential-download-csv"
            @click="downloadCsv"
          >
            下载凭据 CSV 清单
          </button>
          <a class="link cred-goto-audit" href="/audit" data-testid="credential-goto-audit">前往数据审核接件 →</a>
        </div>
        <p v-if="message" class="cred-message" :class="{ error: !ok }" data-testid="credential-message">{{ message }}</p>

        <section v-if="currentCredential" class="cred-existing" data-testid="credential-existing">
          <h4>本报告号已签发的凭据</h4>
          <p>凭据编号：{{ currentCredential.credentialId }}　状态：{{ currentCredential.status }}　签发时间：{{ currentCredential.issuedAt }}</p>
          <p v-if="currentCredential.receipt" data-testid="credential-receipt-reason">
            实际签收结果已落数据审核待办（{{ currentCredential.receipt.auditNo }}）；接件原因：{{ currentCredential.receipt.reason }}
          </p>
          <p v-else-if="currentCredential.verifyRequests.length">
            已发起来源核实：{{ currentCredential.verifyRequests[0]?.reason }}
          </p>
        </section>

        <section class="cred-verify">
          <h4>凭报告号核验原文件与接件原因</h4>
          <div class="verify-bar">
            <input v-model="verifyReportNo" class="cred-input" data-testid="credential-verify-input" placeholder="输入实际报告号，如 RPT-SO-CERT-51-01" />
            <button class="btn" type="button" data-testid="credential-verify-btn" @click="runVerify">核验</button>
          </div>
          <div v-if="verifyResult" class="verify-result" data-testid="credential-verify-result">
            <template v-if="verifyResult.credential">
              <p>采样编号：<strong>{{ verifyResult.credential.samplingCode }}</strong>　报告号：<strong>{{ verifyResult.credential.basis.reportNo }}</strong></p>
              <p>原读数：{{ Object.entries(verifyResult.credential.readings).map(([k, v]) => `${k}=${v}`).join('，') }}</p>
              <p>复核事项：{{ verifyResult.credential.reviewItems.join('；') }}</p>
              <p v-if="verifyResult.receipt" data-testid="verify-receipt-reason">
                接件原因：{{ verifyResult.receipt.reason }}（接件人 {{ verifyResult.receipt.receiver }}，{{ verifyResult.receipt.receivedAt }}）
              </p>
              <p v-else>该报告号尚未产生实际签收结果。</p>
              <details>
                <summary>查看凭据原文件（JSON）</summary>
                <pre class="cred-json" data-testid="credential-original-file">{{ verifyResult.credential.fileContent }}</pre>
              </details>
            </template>
            <p v-else class="cred-warn">未找到报告号「{{ verifyResult.reportNo }}」对应的复核凭据。</p>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { listRows } from '@/data/local-store'
import { ensureModuleSeed } from '@/data/seed-loader'
import { downloadTextFile } from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import {
  CREDENTIAL_CHANGED_EVENT,
  buildReviewItems,
  credentialCsvFilename,
  credentialToCsv,
  detectReportConflicts,
  formalReportsForSampling,
  issueSoilCredential,
  listCredentials,
  matchReportsForSampling,
  verifyByReportNo,
  type SoilCredentialRecord,
  type ReportNoVerification,
} from '@/domain/soil-credential'

const props = defineProps<{ soilRow: EntryRow | null; selectedIds: number[] }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'changed'): void }>()

const soilRows = ref<EntryRow[]>([])
const labRows = ref<EntryRow[]>([])
const soilId = ref<number>(0)
const selectedReportId = ref<number | null>(null)
const reviewText = ref('')
const busy = ref(false)
const message = ref('')
const ok = ref(true)
const verifyReportNo = ref('')
const verifyResult = ref<ReportNoVerification | null>(null)
const credentials = ref<SoilCredentialRecord[]>([])

function reportNo(report: EntryRow): string {
  return String(report['登记编号'] ?? '').trim() || `LAB-${report.id}`
}

const soilRow = computed<EntryRow | null>(() => soilRows.value.find((row) => Number(row.id) === Number(soilId.value)) ?? null)
const samplingCode = computed(() => String(soilRow.value?.['采样编号'] ?? '').trim())
const reports = computed<EntryRow[]>(() => (samplingCode.value ? matchReportsForSampling(samplingCode.value, labRows.value) : []))
const selectedReport = computed<EntryRow | null>(() => reports.value.find((r) => Number(r.id) === Number(selectedReportId.value)) ?? null)
const conflicts = computed(() => (samplingCode.value && selectedReportId.value ? detectReportConflicts(samplingCode.value, Number(selectedReportId.value), labRows.value) : []))
const readingEntries = computed<Record<string, string>>(() => {
  const row = soilRow.value
  if (!row) return {}
  const out: Record<string, string> = {}
  for (const field of ['有机质', '重金属']) {
    if (row[field] !== undefined) out[field] = String(row[field])
  }
  return out
})
const currentCredential = computed<SoilCredentialRecord | null>(() => {
  const report = selectedReport.value
  if (!report || !samplingCode.value) return null
  const no = reportNo(report)
  return credentials.value.find((cred) => cred.samplingCode === samplingCode.value && cred.basis.reportNo === no) ?? null
})

function defaultReviewText(): string {
  if (!soilRow.value) return ''
  const basis = selectedReport.value && String(selectedReport.value.status) === '已确认' ? selectedReport.value : formalReportsForSampling(samplingCode.value, labRows.value)[0] ?? null
  return buildReviewItems(soilRow.value, basis, detectReportConflicts(samplingCode.value, Number(basis?.id ?? -1), labRows.value)).join('\n')
}

function resetReviewItems(): void {
  reviewText.value = defaultReviewText()
}

function refresh(): void {
  soilRows.value = listRows('soil')
  labRows.value = listRows('lab')
  credentials.value = listCredentials()
  if (!soilId.value) {
    const initial = props.soilRow?.id ?? props.selectedIds[0] ?? soilRows.value[0]?.id
    soilId.value = Number(initial ?? 0)
  }
  if (!reports.value.some((r) => Number(r.id) === Number(selectedReportId.value))) {
    selectedReportId.value = formalReportsForSampling(samplingCode.value, labRows.value)[0]?.id != null
      ? Number(formalReportsForSampling(samplingCode.value, labRows.value)[0]!.id)
      : reports.value.find((r) => r.status === '已确认')?.id != null
        ? Number(reports.value.find((r) => r.status === '已确认')!.id)
        : null
  }
  if (!reviewText.value) reviewText.value = defaultReviewText()
}

watch([soilId, selectedReportId], () => {
  reviewText.value = defaultReviewText()
})

async function issueAndDownload(): Promise<void> {
  busy.value = true
  message.value = ''
  try {
    const result = await issueSoilCredential({
      soilId: soilId.value,
      reportId: selectedReportId.value ?? undefined,
      reviewItems: reviewText.value.split('\n'),
      operator: '土壤复核签发',
    })
    ok.value = result.ok
    message.value = result.message
    if (result.ok && result.fileContent && result.filename) {
      downloadTextFile(result.filename, result.fileContent, 'application/json;charset=utf-8')
      refresh()
      emit('changed')
    }
  } catch (error) {
    ok.value = false
    message.value = error instanceof Error ? error.message : '凭据制作失败'
  } finally {
    busy.value = false
  }
}

function runVerify(): void {
  if (!verifyReportNo.value.trim()) return
  verifyResult.value = verifyByReportNo(verifyReportNo.value)
}

function downloadCsv(): void {
  if (!currentCredential.value) return
  downloadTextFile(
    credentialCsvFilename(currentCredential.value),
    credentialToCsv(currentCredential.value),
    'text/csv;charset=utf-8',
  )
}

function onChanged(): void {
  refresh()
}

onMounted(async () => {
  await Promise.all([ensureModuleSeed('soil'), ensureModuleSeed('lab')])
  refresh()
  window.addEventListener(CREDENTIAL_CHANGED_EVENT, onChanged)
  window.addEventListener('storage', onChanged)
})
onBeforeUnmount(() => {
  window.removeEventListener(CREDENTIAL_CHANGED_EVENT, onChanged)
  window.removeEventListener('storage', onChanged)
})
</script>

<style scoped>
.soil-cred-modal { width: min(760px, 100%); }
.cred-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 12px; }
.cred-head h3 { margin: 0 0 4px; }
.cred-sub { margin: 0; color: #5b6472; font-size: 13px; }
.cred-body { display: flex; flex-direction: column; gap: 14px; }
.cred-field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.cred-select, .cred-input, .cred-textarea { width: 100%; border: 1px solid var(--border, #d0d5dd); border-radius: 6px; padding: 7px 9px; font: inherit; }
.cred-textarea { resize: vertical; }
.cred-readings h4, .cred-reports h4, .cred-verify h4 { margin: 0 0 8px; font-size: 14px; }
.report-card { border: 1px solid var(--border, #d0d5dd); border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; }
.report-card.is-basis { border-color: #1f6feb; background: #f5f9ff; }
.report-card.is-locked { background: #fafafa; opacity: 0.92; }
.report-option { display: flex; gap: 10px; align-items: flex-start; cursor: pointer; }
.report-main { display: flex; flex-direction: column; gap: 3px; font-size: 13px; }
.report-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.report-meta { color: #475467; font-size: 12.5px; }
.status-badge { font-size: 12px; padding: 1px 8px; border-radius: 999px; background: #eef2f7; color: #475467; }
.status-badge[data-status='已确认'] { background: #e7f6ec; color: #177245; }
.status-badge[data-status='草稿'] { background: #fff4e5; color: #b54708; }
.status-badge[data-status='待确认'] { background: #fffaeb; color: #b54708; }
.cred-warn { color: #b54708; font-size: 13px; margin: 4px 0; }
.cred-warn.inline { display: inline; }
.conflict-banner { border: 1px solid #f0a5a5; background: #fef3f2; color: #912018; border-radius: 8px; padding: 10px 12px; font-size: 13px; }
.cred-actions { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.cred-message { font-size: 13px; margin: 0; color: #177245; }
.cred-message.error { color: #b42318; }
.cred-existing, .cred-verify { border-top: 1px dashed var(--border, #d0d5dd); padding-top: 12px; }
.verify-bar { display: flex; gap: 8px; }
.verify-bar .cred-input { flex: 1; }
.verify-result { margin-top: 10px; font-size: 13px; background: #f8fafc; border: 1px solid var(--border, #e4e7ec); border-radius: 8px; padding: 10px 12px; }
.cred-json { max-height: 260px; overflow: auto; background: #0f172a; color: #dbeafe; padding: 10px; border-radius: 6px; font-size: 12px; }
.btn.small { padding: 3px 10px; font-size: 12px; align-self: flex-start; }
</style>
