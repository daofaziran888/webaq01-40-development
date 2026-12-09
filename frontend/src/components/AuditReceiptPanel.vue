<template>
  <section class="audit-receipt-panel" data-testid="audit-receipt-panel">
    <header class="arp-head">
      <h3>土壤复核凭据 · 接件签收待办</h3>
      <p>
        仅以<strong>已确认报告</strong>为正式依据；草稿 / 待确认报告只作冲突历史。
        签收结果按报告号唯一落盘，可凭报告号核验原文件与接件原因。
      </p>
    </header>

    <!-- 凭报告号核验 -->
    <div class="arp-lookup">
      <input
        v-model="lookupNo"
        class="cred-input"
        data-testid="audit-receipt-lookup-input"
        placeholder="凭报告号核验原文件 / 接件原因"
        @keyup.enter="runLookup"
      />
      <button class="btn" type="button" data-testid="audit-receipt-lookup-btn" @click="runLookup">核验报告号</button>
    </div>
    <div v-if="lookup" class="arp-lookup-result" data-testid="audit-receipt-lookup-result">
      <template v-if="lookup.credential">
        <p>
          采样编号 <strong>{{ lookup.credential.samplingCode }}</strong> ｜ 报告号 <strong>{{ lookup.credential.basis.reportNo }}</strong>
          ｜ 凭据状态 {{ lookup.credential.status }}
        </p>
        <p>原读数：{{ Object.entries(lookup.credential.readings).map(([k, v]) => `${k}=${v}`).join('，') }}</p>
        <p v-if="lookup.receipt" data-testid="audit-lookup-reason">
          接件原因：{{ lookup.receipt.reason }}（{{ lookup.receipt.receiver }}，{{ lookup.receipt.receivedAt }}）
        </p>
        <p v-else>该报告号尚未签收。</p>
        <details>
          <summary>查看凭据原文件</summary>
          <pre class="cred-json">{{ lookup.credential.fileContent }}</pre>
        </details>
      </template>
      <p v-else class="cred-warn">未找到报告号「{{ lookup.reportNo }}」的凭据材料。</p>
    </div>

    <!-- 已签发、等待实验室签收的材料 -->
    <h4 class="arp-section-title">待签收的签发材料（{{ pendingCredentials.length }}）</h4>
    <p v-if="!pendingCredentials.length" class="arp-empty">
      暂无待签收材料。请在「土壤检测」页勾选真实采样编号行，点击「土壤复核凭据下载」，选择已确认报告制作材料。
    </p>
    <article
      v-for="cred in pendingCredentials"
      :key="cred.credentialId"
      class="arp-card"
      :data-testid="`audit-cred-card-${cred.credentialId}`"
    >
      <div class="arp-card-head">
        <span class="arp-code">采样编号：<strong>{{ cred.samplingCode }}</strong></span>
        <span class="arp-code">实际报告号：<strong data-testid="audit-card-report-no">{{ cred.basis.reportNo }}</strong></span>
        <span class="status-badge" :data-status="cred.status">{{ cred.status }}</span>
      </div>
      <p class="arp-meta">
        依据范围：{{ cred.basis.indicators || '—' }}｜{{ cred.basis.method || '—' }}｜版本 {{ cred.basis.version || '—' }}｜签发人 {{ cred.issuedBy }}
      </p>
      <p class="arp-meta">原读数：{{ Object.entries(cred.readings).map(([k, v]) => `${k}=${v}`).join('，') }}</p>
      <div v-if="conflictsFor(cred).length" class="conflict-banner" data-testid="audit-card-conflict">
        版本冲突：{{ conflictsFor(cred).map((c) => `${c.reportNo}（${c.status}）`).join('、') }} 与首次签发依据不一致；
        可凭第一次签发范围继续核验，或要求签发人核实来源后再接件。
      </div>
      <details class="arp-details">
        <summary>需要复核的事项（{{ cred.reviewItems.length }}）</summary>
        <ul><li v-for="(item, i) in cred.reviewItems" :key="i">{{ item }}</li></ul>
      </details>
      <details class="arp-details">
        <summary>查看凭据原文件</summary>
        <pre class="cred-json" data-testid="audit-cred-original">{{ cred.fileContent }}</pre>
      </details>
      <label class="arp-reason-field">
        <span>接件原因（签收后随报告号留存核验）</span>
        <textarea
          v-model="reasonDrafts[cred.credentialId]"
          rows="2"
          class="cred-textarea"
          :data-testid="`audit-receipt-reason-${cred.credentialId}`"
        ></textarea>
      </label>
      <div class="arp-actions">
        <button
          class="btn primary"
          type="button"
          :data-testid="`audit-accept-${cred.credentialId}`"
          :disabled="busyId === cred.credentialId"
          @click="accept(cred)"
        >
          确认接件签收
        </button>
        <button
          class="btn"
          type="button"
          :data-testid="`audit-verify-source-${cred.credentialId}`"
          :disabled="busyId === cred.credentialId"
          @click="verifySource(cred)"
        >
          只查历史 · 要求签发人核实来源
        </button>
        <span v-if="feedback[cred.credentialId]" class="arp-feedback" :class="{ error: feedbackError[cred.credentialId] }">
          {{ feedback[cred.credentialId] }}
        </span>
      </div>
    </article>

    <!-- 已落到数据审核待办的签收结果，执行实际接办 -->
    <h4 class="arp-section-title">签收结果 · 数据审核待办接办（{{ receiptAuditRows.length }}）</h4>
    <p v-if="!receiptAuditRows.length" class="arp-empty">尚无签收结果；两页并发签收同一报告号时只会产生一份结果。</p>
    <article
      v-for="audit in receiptAuditRows"
      :key="String(audit.id)"
      class="arp-card"
      :data-testid="`audit-todo-card-${audit.id}`"
      :data-audit-status="String(audit.status)"
    >
      <div class="arp-card-head">
        <span class="arp-code">审核编号：<strong>{{ audit['审核编号'] }}</strong></span>
        <span class="arp-code">采样编号：<strong>{{ audit['采样编号'] }}</strong></span>
        <span class="arp-code">报告号：<strong>{{ audit['报告号'] }}</strong></span>
        <span class="status-badge" :data-status="String(audit.status)">{{ audit.status }}</span>
      </div>
      <p class="arp-meta" data-testid="audit-todo-reason">接件原因：{{ audit['接件原因'] || '—' }}（接件人 {{ audit['接件人'] || '—' }}，{{ audit['签收时间'] || '—' }}）</p>
      <p class="arp-meta">{{ audit['附注'] }}</p>
      <div class="arp-actions">
        <button
          v-if="String(audit.status) !== '已确认'"
          class="btn primary"
          type="button"
          :data-testid="`audit-advance-${audit.id}`"
          :disabled="busyId === `advance-${audit.id}`"
          @click="advance(Number(audit.id))"
        >
          实际接办 · 核验旧材料进入下一步
        </button>
        <span v-else class="arp-done" data-testid="audit-advanced-done">已接办：旧材料已进入下一步</span>
        <span v-if="advanceMessage[Number(audit.id)]" class="arp-feedback" :class="{ error: advanceError[Number(audit.id)] }">
          {{ advanceMessage[Number(audit.id)] }}
        </span>
      </div>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'

import { listRows } from '@/data/local-store'
import {
  CREDENTIAL_CHANGED_EVENT,
  acceptSoilReceipt,
  completeReceiptHandover,
  detectReportConflicts,
  listCredentials,
  listReceiptAuditRows,
  requestSourceVerification,
  verifyByReportNo,
  type ConflictReport,
  type ReportNoVerification,
  type SoilCredentialRecord,
} from '@/domain/soil-credential'
import type { EntryRow } from '@/data/types'
import { ensureModuleSeed } from '@/data/seed-loader'

const emit = defineEmits<{ (e: 'changed'): void }>()

const credentials = ref<SoilCredentialRecord[]>([])
const receiptAuditRows = ref<EntryRow[]>([])
const reasonDrafts = reactive<Record<string, string>>({})
const feedback = reactive<Record<string, string>>({})
const feedbackError = reactive<Record<string, boolean>>({})
const advanceMessage = reactive<Record<number, string>>({})
const advanceError = reactive<Record<number, boolean>>({})
const busyId = ref('')
const lookupNo = ref('')
const lookup = ref<ReportNoVerification | null>(null)

const pendingCredentials = computed(() =>
  credentials.value.filter((cred) => !cred.receipt && cred.status !== '已接办'),
)

/** 接办页实时计算同采样编号的后续版本冲突（草稿可能在材料签发后才加入）。 */
function conflictsFor(cred: SoilCredentialRecord): ConflictReport[] {
  return detectReportConflicts(cred.samplingCode, cred.basis.reportId, listRows('lab'))
}

function defaultReason(cred: SoilCredentialRecord): string {
  return `已凭第一次签发的已确认报告「${cred.basis.reportNo}」明确范围核对采样编号「${cred.samplingCode}」的原读数与报告依据，原材料齐备，同意接件签收`
}

function refresh(): void {
  credentials.value = listCredentials()
  receiptAuditRows.value = listReceiptAuditRows()
  for (const cred of credentials.value) {
    if (!reasonDrafts[cred.credentialId]) reasonDrafts[cred.credentialId] = defaultReason(cred)
  }
  emit('changed')
}

async function accept(cred: SoilCredentialRecord): Promise<void> {
  busyId.value = cred.credentialId
  feedback[cred.credentialId] = ''
  try {
    const result = await acceptSoilReceipt({
      credentialId: cred.credentialId,
      reason: reasonDrafts[cred.credentialId] ?? defaultReason(cred),
      receiver: '数据审核接件人',
    })
    feedback[cred.credentialId] = result.message
    feedbackError[cred.credentialId] = !result.ok
    refresh()
  } catch (error) {
    feedback[cred.credentialId] = error instanceof Error ? error.message : '签收失败'
    feedbackError[cred.credentialId] = true
  } finally {
    busyId.value = ''
  }
}

async function verifySource(cred: SoilCredentialRecord): Promise<void> {
  busyId.value = cred.credentialId
  feedback[cred.credentialId] = ''
  const liveConflicts = conflictsFor(cred)
  const reason = `同一采样编号下存在未确认版本报告（${liveConflicts.filter((c) => c.status !== '已确认').map((c) => `${c.reportNo}/${c.status}`).join('、') || '待核实'}），依据范围冲突，请签发人核实报告「${cred.basis.reportNo}」的来源后再接件`
  try {
    const result = await requestSourceVerification({ credentialId: cred.credentialId, reason, requester: '数据审核接件人' })
    feedback[cred.credentialId] = result.message
    feedbackError[cred.credentialId] = !result.ok
    refresh()
  } catch (error) {
    feedback[cred.credentialId] = error instanceof Error ? error.message : '核实请求失败'
    feedbackError[cred.credentialId] = true
  } finally {
    busyId.value = ''
  }
}

async function advance(auditId: number): Promise<void> {
  busyId.value = `advance-${auditId}`
  advanceMessage[auditId] = ''
  try {
    const result = await completeReceiptHandover(auditId)
    advanceMessage[auditId] = result.message + (result.notices?.length ? `（${result.notices.join('；')}）` : '')
    advanceError[auditId] = !result.ok
    refresh()
  } catch (error) {
    advanceMessage[auditId] = error instanceof Error ? error.message : '接办失败'
    advanceError[auditId] = true
  } finally {
    busyId.value = ''
  }
}

function runLookup(): void {
  if (!lookupNo.value.trim()) return
  lookup.value = verifyByReportNo(lookupNo.value)
}

function onExternalChange(): void {
  refresh()
}

onMounted(async () => {
  await ensureModuleSeed('audit')
  refresh()
  window.addEventListener(CREDENTIAL_CHANGED_EVENT, onExternalChange)
  window.addEventListener('storage', onExternalChange)
})
onBeforeUnmount(() => {
  window.removeEventListener(CREDENTIAL_CHANGED_EVENT, onExternalChange)
  window.removeEventListener('storage', onExternalChange)
})
</script>

<style scoped>
.audit-receipt-panel { border: 1px solid var(--border, #e4e7ec); border-radius: 12px; background: #fff; padding: 16px; margin: 14px 0; }
.arp-head h3 { margin: 0 0 6px; }
.arp-head p { margin: 0 0 12px; color: #5b6472; font-size: 13px; }
.arp-lookup { display: flex; gap: 8px; margin-bottom: 10px; }
.arp-lookup .cred-input { flex: 1; border: 1px solid var(--border, #d0d5dd); border-radius: 6px; padding: 7px 9px; font: inherit; }
.arp-lookup-result { background: #f8fafc; border: 1px solid var(--border, #e4e7ec); border-radius: 8px; padding: 10px 12px; font-size: 13px; margin-bottom: 12px; }
.arp-section-title { font-size: 14px; margin: 16px 0 8px; }
.arp-empty { color: #667085; font-size: 13px; background: #f8fafc; border-radius: 8px; padding: 10px 12px; }
.arp-card { border: 1px solid var(--border, #e4e7ec); border-radius: 10px; padding: 12px 14px; margin-bottom: 10px; display: flex; flex-direction: column; gap: 6px; }
.arp-card-head { display: flex; gap: 14px; flex-wrap: wrap; align-items: center; font-size: 13px; }
.arp-code { color: #344054; }
.arp-meta { margin: 0; font-size: 12.5px; color: #475467; }
.arp-reason-field { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: #475467; }
.cred-textarea { border: 1px solid var(--border, #d0d5dd); border-radius: 6px; padding: 7px 9px; font: inherit; resize: vertical; }
.arp-actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.arp-feedback { font-size: 12.5px; color: #177245; }
.arp-feedback.error { color: #b42318; }
.arp-done { font-size: 13px; color: #177245; font-weight: 600; }
.arp-details { font-size: 12.5px; }
.arp-details summary { cursor: pointer; color: #1f6feb; }
.arp-details ul { margin: 6px 0 0; padding-left: 18px; }
.conflict-banner { border: 1px solid #f0a5a5; background: #fef3f2; color: #912018; border-radius: 8px; padding: 8px 10px; font-size: 12.5px; }
.status-badge { font-size: 12px; padding: 1px 8px; border-radius: 999px; background: #eef2f7; color: #475467; }
.status-badge[data-status='已确认'] { background: #e7f6ec; color: #177245; }
.status-badge[data-status='待确认'] { background: #fffaeb; color: #b54708; }
.status-badge[data-status='草稿'] { background: #fff4e5; color: #b54708; }
.cred-json { max-height: 240px; overflow: auto; background: #0f172a; color: #dbeafe; padding: 10px; border-radius: 6px; font-size: 12px; white-space: pre-wrap; word-break: break-all; }
.cred-warn { color: #b54708; font-size: 13px; }
</style>
