import { classify, payroll } from './payroll'
import { leaveSummaryText } from './leavePay'
import type { Employee, SlipStyle, SalaryItem } from './types'

/**
 * 邮件正文全部使用「内联样式 + table 布局」：
 * Outlook / QQ 邮箱 / 网易 / 企业邮箱都会剥掉 <style> 标签或不支持 class 选择器，
 * 只有写进 style 属性的样式在所有客户端都生效。
 */
const FONT = "-apple-system,'PingFang SC','Microsoft YaHei','Segoe UI',Arial,sans-serif"

const FOOTER =
  '本邮件由系统自动发送，请勿回复。\n如对工资数据有疑问，请在收到邮件后 3 个工作日内联系人资部。'

function esc(s: string) {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] as string)
}

// 预览和发送共用同一套标题格式，批次仍按 YYYY-MM 存储。
export function renderSubject(tpl: string, sheet: string, name: string, month: string, type: string) {
  const values: Record<string, string> = {
    sheet, name, type,
    month: month.replace(/^(\d{4})-(0[1-9]|1[0-2])$/, (_, year, m) => year + '年' + Number(m) + '月'),
  }
  return (tpl || '{sheet}').replace(/\{(sheet|name|month|type)\}/g, (_, key) => values[key]).trim()
}

/** 列表展示用的主数值（实发优先） */
export function mainValue(e: Employee) {
  const hit =
    e.items.find((i) => i.key.includes('实发')) ?? [...e.items].reverse().find((i) => i.bold && i.value)
  return hit?.value ?? ''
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

// 只整理金额的显示格式，不对原始金额四舍五入，也不转换工号等文本。
function displayValue(it: SalaryItem) {
  const raw = it.value.trim()
  if (/备注|说明|编号|工号|天数|小时|月份|日期/.test(it.key)) return it.value
  if (!/工资|奖金|津贴|补贴|全勤奖|保险|公积金|个税|所得税|扣款|合计|实发|社保|医保|加班费|提成|总计/.test(it.key)) return it.value
  const match = /^([¥￥]?-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/.exec(raw)
  if (!match) return it.value
  const whole = match[2].replace(/,/g, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return match[1] + whole + '.' + (match[3] || '').padEnd(2, '0')
}

function layout(e: Employee, style?: SlipStyle) {
  const items = visible(e, style)
  const net = items.find(i => /^(实发总计|实发工资|实发合计|实发金额|实发)$/.test(i.key) && i.value) ?? items.find(i => i.key.includes('实发') && i.value)
  const info: SalaryItem[] = [], notes: SalaryItem[] = []
  const groups: {title:string; rows:SalaryItem[]}[] = []
  const { total } = payroll(e.items, e.hasIncomeColumns)
  const { fields, structured } = classify(e.items)
  const deductions: SalaryItem[] = []
  const other: SalaryItem[] = []
  let title = items.some(i => fields.get(i) === 'income') ? '工资收入' : '工资明细'
  for (const it of items) {
    const kind = fields.get(it)
    if (it === net || it.key === '扣款合计' || kind === 'separator') continue
    if (kind === 'deduction') { deductions.push(it); continue }
    if (kind === 'info') {
      if (/^(姓名|员工姓名)$/.test(it.key) && it.value === e.name) continue
      info.push(it)
      continue
    }
    if (kind === 'note') { notes.push(it); continue }
    if (structured && kind === 'other') { other.push(it); continue }
    if (it.bold && !it.value) {
      title = it.key
      continue
    }
    if (groups.at(-1)?.title !== title) groups.push({title,rows:[]})
    groups[groups.length-1].rows.push(it)
  }
  if (other.length) groups.unshift({title:'其他信息',rows:other})
  if (total !== undefined && !style?.hidden.includes('扣款合计'))
    deductions.push({key:'扣款合计',value:total,bold:true})
  if (deductions.length) groups.push({title:'扣款明细',rows:deductions})
  if (e.leaveRecords?.length && !notes.some(n => /请假/.test(n.value))) {
    const line = '请假：' + leaveSummaryText(e.leaveRecords)
    const idx = notes.findIndex(n => n.key === '备注')
    if (idx >= 0) notes[idx] = { ...notes[idx], value: notes[idx].value + '\n' + line }
    else notes.push({ key: '备注', value: line, bold: false })
  }
  return {net, info, notes, groups}
}

const table = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;table-layout:fixed;border-collapse:collapse">'
const lines = (value:string) => esc(value).replace(/\r?\n/g, '<br>')

function detailRow(it: SalaryItem, accent:string) {
  const strong = it.bold || /合计|总计/.test(it.key)
  const cell = 'padding:9px 6%;font-size:14px;line-height:21px;border-bottom:1px solid #edf1f4;'
    + (strong ? `background:#f3f7f9;font-weight:700;color:${accent};` : '')
  return `<tr>
    <td style="color:#506175;${cell}padding-right:4px">${esc(it.key)}</td>
    <td align="right" style="color:#192c40;${cell}padding-left:4px;font-variant-numeric:tabular-nums">${lines(displayValue(it))}</td>
  </tr>`
}

export function renderHtml(e: Employee, subject: string, footer = FOOTER, style?: SlipStyle) {
  if (style) validateStyle(style)
  const color = style?.color || '#008575'
  const [r,g,b] = [1,3,5].map(i => (parseInt(color.slice(i,i+2),16)/255)**2.2)
  const light = r*.2126+g*.7152+b*.0722 > .20
  const ink = light ? '#061522' : '#ffffff'
  const accent = light ? '#163347' : color
  const {net,info,notes,groups} = layout(e,style)
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(subject)}</title></head>
<body style="margin:0;background:#edf2f6;font-family:${FONT};color:#172b3d">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">您的工资条已生成，请在安全环境下查看并核对明细。</div>
${table}<tr><td align="center" style="padding:16px 8px;overflow-wrap:anywhere;word-break:break-word">
<!--[if mso]><table role="presentation" width="580"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:580px;table-layout:fixed;border-radius:16px;overflow:hidden;text-align:left">
<tr><td bgcolor="${color}" style="padding:22px 6% 26px;color:${ink};border-radius:16px 16px 0 0">
  ${style?.logo ? `<img alt="" src="${style.logo}" width="48" style="display:block;margin-bottom:12px">` : ''}
  ${style?.company ? `<div style="font-size:14px;margin-bottom:8px">${esc(style.company)}</div>` : ''}
  <div style="font-weight:700;font-size:18px;line-height:1.5">${esc(subject)}</div>

</td></tr>
<tr><td style="padding:18px 6%;border-bottom:1px solid #e3eaf0">
  <strong style="font-size:17px">${esc(e.name)}</strong>
  ${info.length ? `<div>${info.map(i=>`<span style="display:inline-block;margin:5px 12px 0 0;font-size:13px;color:#52657a">${esc(i.key)}&nbsp; ${esc(i.value)}</span>`).join('')}</div>` : ''}
</td></tr>
${groups.map(group=>`<tr><td style="padding:20px 6% 6px">
  <div style="border-left:4px solid ${group.title==='扣款明细'?'#cc782e':color};padding-left:9px;font-weight:700;font-size:15px;line-height:18px">${esc(group.title)}</div>
</td></tr><tr><td>${table}${group.rows.map(i=>detailRow(i,accent)).join('')}</table></td></tr>`).join('')}
  ${net ? `<tr><td bgcolor="#EFF8F6" style="padding:16px 6%;background-color:#EFF8F6;border-top:1px solid #CDE5DF;color:#365F59"><div style="font-size:14px">${esc(net.key)}</div>
  <div style="color:#105C51;font-size:30px;font-weight:700;line-height:1.35;font-family:Arial,${FONT}">${esc(displayValue(net))}</div></td></tr>` : ''}
${notes.map(i=>`<tr><td style="padding:16px 6%;font-size:14px;line-height:1.7;color:#405269"><b>${esc(i.key)}</b><br>${lines(i.value)}</td></tr>`).join('')}
<tr><td bgcolor="#f6f8fb" style="padding:16px 6%;font-size:12px;line-height:1.8;color:#566779;border-radius:0 0 16px 16px">
<b>个人薪资信息，请妥善保管</b>${footer ? '<br>'+lines(footer) : ''}
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`
}

export function renderText(e: Employee, subject: string, footer = FOOTER, style?: SlipStyle) {
  const {net,info,notes,groups} = layout(e,style)
  const row = (i:SalaryItem) => i.key + ': ' + displayValue(i)
  return [style?.company,subject,e.name,...info.map(row),
    ...groups.flatMap(g=>['\n【'+g.title+'】',...g.rows.map(row)]),
    net && row(net),...notes.map(row),'\n个人薪资信息，请妥善保管',footer].filter(Boolean).join('\n')
}
