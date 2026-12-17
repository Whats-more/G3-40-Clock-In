import tailwindcss from '@tailwindcss/vite';
import { defineNuxtConfig } from 'nuxt/config';

export default defineNuxtConfig({
  compatibilityDate: '2025-01-01',
  devtools: { enabled: false },
  modules: ['@pinia/nuxt'],
  css: ['~/assets/css/main.css'],

  nitro: {
    preset: process.env.NITRO_PRESET || undefined,
    cloudflare: {
      nodeCompat: true,
    },
  },

  app: {
    head: {
      htmlAttrs: { lang: 'zh-CN' },
      title: '请求帮忙考勤',
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        {
          name: 'description',
          content:
            '简洁的考勤协助申请表单与管理员查询后台，支持成员拼音搜索、自定义名单及密码保护的请求管理列表。',
        },
        { property: 'og:title', content: '请求帮忙考勤' },
        {
          property: 'og:description',
          content:
            '简洁的考勤协助申请表单与管理员查询后台，支持成员拼音搜索、自定义名单及密码保护的请求管理列表。',
        },
        { property: 'og:type', content: 'website' },
        { name: 'twitter:card', content: 'summary_large_image' },
      ],
      link: [
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
        {
          rel: 'stylesheet',
          href: 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Noto+Sans+SC:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap',
        },
      ],
    },
  },

  vite: {
    plugins: [tailwindcss()],
    optimizeDeps: {
      include: ['lucide-vue-next', 'pinyin-pro', '@tanstack/vue-query', '@trpc/client'],
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  },
});
