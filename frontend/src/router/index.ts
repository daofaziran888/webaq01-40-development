import { createRouter, createWebHistory } from 'vue-router'

// 视图按路由分包：首屏（如 /soil 行可选用）只加载当前工作台 chunk，
// 运营概览等其他页面的代码不会进入土壤页的初始脚本传输。
const Overview = () => import('@/views/Overview.vue')
const WorkbenchView = () => import('@/views/WorkbenchView.vue')

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router
