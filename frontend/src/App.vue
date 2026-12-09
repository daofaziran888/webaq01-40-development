<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">环境监测记录</h1>
      <nav class="nav-list">
        <a
          v-for="item in navItems"
          :key="item.path"
          :href="item.path"
          class="nav-item"
          :class="{ 'router-link-active': isActive(item.path) }"
        >
          {{ item.label }}
        </a>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">登记流域监测点位与水质分析数据，管理样品流转与超标报警，生成监测月报。</span>
      </header>
      <Overview v-if="routeKey === 'overview'" />
      <WorkbenchView v-else :module-key="routeKey" />
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'

import { MODULE_BY_KEY } from '@/data/modules'

// 视图按当前路径按需分包；土壤页首屏只加载 WorkbenchView 与其数据层。
const Overview = defineAsyncComponent(() => import('@/views/Overview.vue'))
const WorkbenchView = defineAsyncComponent(() => import('@/views/WorkbenchView.vue'))

const navItems = [
  { label: '运营概览', path: '/' },
  { label: '监测站点', path: '/station' },
  { label: '水质记录', path: '/water' },
  { label: '噪声监测', path: '/noise' },
  { label: '气体分析', path: '/air' },
  { label: '土壤检测', path: '/soil' },
  { label: '巡查路径', path: '/patrol' },
  { label: '监测设备', path: '/device' },
  { label: '分析报告', path: '/lab' },
  { label: '现场照片', path: '/photo' },
  { label: '流量测定', path: '/flow' },
  { label: '浮游生物', path: '/plankton' },
  { label: '底泥记录', path: '/sediment' },
  { label: '超标报警', path: '/alert' },
  { label: '样品流转', path: '/transfer' },
  { label: '标样核查', path: '/calibration' },
  { label: '监测月报', path: '/monthly' },
  { label: '班次交班', path: '/handover' },
  { label: '数据审核', path: '/audit' },
]

// 轻量路径解析：直接打开 /soil、/audit 或点击侧栏（整页导航）都能落到对应模块，
// 不把 vue-router 打进土壤页首屏脚本。
const pathname = ref(typeof window === 'undefined' ? '/' : window.location.pathname)

const routeKey = computed<string>(() => {
  const path = pathname.value
  if (path === '/' || path === '') return 'overview'
  const key = path.replace(/^\/+/, '').split('/')[0]
  return MODULE_BY_KEY.has(key) ? key : 'overview'
})

function isActive(path: string): boolean {
  if (path === '/') return routeKey.value === 'overview'
  return routeKey.value !== 'overview' && path === `/${routeKey.value}`
}
</script>
