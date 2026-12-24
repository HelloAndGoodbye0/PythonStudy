export const beijingOffsetMs = 8 * 60 * 60 * 1000

export function formatBeijingTime(value: string) {
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}
