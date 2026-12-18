import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(({ mode }) => {
  // 读 .env / .env.{mode} / .env.local（'' = 不限制前缀，端口类变量也能读到）
  const env = loadEnv(mode, process.cwd(), '')
  const port = Number(env.WEB_PORT || 8000)
  const backend = env.BACKEND || `http://127.0.0.1:${Number(env.PORT || 3001)}`

  return {
    plugins: [vue()],
    server: {
      port,
      fs: {deny:['.env','.env.*','*.{crt,pem}','**/.git/**','**/server/data/**','**/.testrun/**','**/*.sqlite*']},
      proxy: {
        '/api': { target: backend, changeOrigin: true },
      },
    },
    build: { outDir: 'dist', chunkSizeWarningLimit: 900 },
  }
})
