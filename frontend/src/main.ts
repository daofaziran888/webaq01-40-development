import { createApp } from 'vue'

import App from './App.vue'
import './styles/global.css'

// 路由由 App.vue 内的轻量路径解析承担（侧栏为原生链接，直接打开 /soil 等地址可用），
// 不再静态注册 vue-router，以压缩土壤页首屏脚本传输量。
const app = createApp(App)
app.mount('#app')
