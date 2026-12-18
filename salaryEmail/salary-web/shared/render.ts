import type { Employee, SlipStyle } from './types'

/**
 * 邮件正文全部使用「内联样式 + table 布局」：
 * Outlook / QQ 邮箱 / 网易 / 企业邮箱都会剥掉 <style> 标签或不支持 class 选择器，
 * 只有写进 style 属性的样式在所有客户端都生效。
 */
const FONT = "-apple-system,'PingFang SC','Microsoft YaHei','Segoe UI',Arial,sans-serif"

const FOOTER =
  '本邮件由系统自动发送，请勿回复。<br>如对工资数据有疑问，请在收到邮件后 3 个工作日内联系人资部。'

function esc(s: string) {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] as string)
}

/** 主题模板：支持 {sheet} {name} */
export function renderSubject(tpl: string, sheet: string, name: string) {
  return (tpl || '{sheet}')
    .replace(/\{sheet\}/g, sheet)
    .replace(/\{name\}/g, name)
    .trim()
}

/** 列表展示用的主数值（实发优先） */
export function mainValue(e: Employee) {
  const hit =
    e.items.find((i) => i.key.includes('实发')) ?? [...e.items].reverse().find((i) => i.bold && i.value)
  return hit?.value ?? ''
}

/** 明细行：普通行 / 分组标题行（bold 且无值）/ 合计强调行（bold） */
function rowHtml(color: string, it: { key: string; value: string; bold: boolean }) {
  if (it.bold && !it.value) {
    return (
      `<tr><td colspan="2" style="padding:16px 24px 6px;font-size:12px;font-weight:700;color:#64748b;` +
      `letter-spacing:1px;background:#f8fafc;border-top:1px solid #e8eef5;">${esc(it.key)}</td></tr>`
    )
  }
  if (it.bold) {
    return (
      `<tr>` +
      `<td style="padding:12px 24px;font-size:13px;font-weight:700;color:${color};background:#f4f7f9;` +
      `border-top:1px solid #dce7eb;">${esc(it.key)}</td>` +
      `<td style="padding:12px 24px;font-size:15px;font-weight:700;color:${color};text-align:right;` +
      `white-space:nowrap;background:#f4f7f9;border-top:1px solid #dce7eb;">${esc(it.value || '-')}</td>` +
      `</tr>`
    )
  }
  return (
    `<tr>` +
    `<td style="padding:10px 24px;font-size:13px;color:#64748b;border-bottom:1px solid #f1f5f9;">${esc(it.key)}</td>` +
    `<td style="padding:10px 24px;font-size:14px;color:#111827;text-align:right;white-space:nowrap;` +
    `font-variant-numeric:tabular-nums;border-bottom:1px solid #f1f5f9;">${esc(it.value || '-')}</td>` +
    `</tr>`
  )
}

export function validateStyle(s: SlipStyle) {
  if (
    !s ||
    typeof s.company !== 'string' ||
    s.company.length > 80 ||
    typeof s.color !== 'string' ||
    !/^#[0-9a-f]{6}$/i.test(s.color) ||
    typeof s.logo !== 'string' ||
    s.logo.length > 70000 ||
    (s.logo && !/^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(s.logo)) ||
    !Array.isArray(s.hidden) ||
    s.hidden.some((k) => typeof k !== 'string' || k.includes('实发'))
  )
    throw Error('请检查公司名称、主题色、Logo 和显示字段')
}
function visible(e: Employee, style?: SlipStyle) {
  const primary =
    e.items.find((it) => it.key.includes('实发')) ?? [...e.items].reverse().find((it) => it.bold && it.value)
  return e.items.filter((it) => it === primary || !style?.hidden.includes(it.key))
}
export function renderHtml(e: Employee, subject: string, footer = FOOTER, style?: SlipStyle) {
  // 头部已经展示主题；副行只补主题里没有的信息（表名/月份），避免重复
  if (style) validateStyle(style)
  const color = style?.color || '#008575'
  const rgb = [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16))
  const light = rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114 > 155
  const ink = light ? '#142e40' : '#ffffff'
  const sub = e.sheet && !subject.includes(e.sheet) ? esc(e.sheet) : ''

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:24px 12px;background:#eef2f7;font-family:${FONT};">
<center>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;">
  <tr>
    <td style="background:${color};padding:22px 24px;">
      ${style?.logo ? `<img alt="" src="${style.logo}" width="54" style="max-height:68px;object-fit:contain;margin-bottom:8px"/>` : ''}
      ${style?.company ? `<div style="color:${ink};margin-bottom:8px">${esc(style.company)}</div>` : ''}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td style="font-size:17px;font-weight:700;color:${ink};letter-spacing:1px;">${esc(subject)}</td>
        </tr>
        ${sub ? `<tr><td style="padding-top:6px;font-size:12px;color:${ink};">${sub}</td></tr>` : ''}
      </table>
    </td>
  </tr>
  <tr>
    <td style="padding:22px 24px 10px;">
      <div style="font-size:22px;font-weight:700;color:#0f172a;">${esc(e.name)}</div>
      <div style="margin-top:4px;font-size:12px;color:#94a3b8;">以下是您本期的工资明细</div>
    </td>
  </tr>
  <tr>
    <td style="padding:0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        ${visible(e, style)
          .map((it) => rowHtml(light ? '#142e40' : color, it))
          .join('\n')}
      </table>
    </td>
  </tr>
  <tr>
    <td style="padding:16px 24px 22px;border-top:1px solid #eef2f7;font-size:12px;color:#94a3b8;line-height:1.8;">
      ${esc(footer).replace(/\n/g, '<br>')}
    </td>
  </tr>
</table>
</center>
</body>
</html>`
}

export function renderText(e: Employee, subject: string, footer = FOOTER, style?: SlipStyle) {
  const lines = visible(e, style).map((it) =>
    it.bold && !it.value ? `【${it.key}】` : `${it.key}: ${it.value || '-'}`,
  )
  return [style?.company || '', subject, e.name, '', ...lines, '', footer].join('\n')
}
