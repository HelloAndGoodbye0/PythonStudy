interface Rule {
  /** 限定请求方法；缺省表示除 GET 外的所有写操作 */
  method?: string[]
  path: RegExp
  label: string | ((m: RegExpMatchArray) => string)
}

/**
 * 敏感操作的兜底标签。只有写接口会命中；已写入明细日志的请求会跳过这里，
 * 因此这里主要用于覆盖没有单独记录的操作（如设置、预约、单人补卡）。
 */
const rules: Rule[] = [
  { method: ['PUT'], path: /^\/settings$/, label: '修改邮件设置' },
  { method: ['POST'], path: /^\/settings\/test$/, label: '发送测试邮件' },
  { method: ['POST'], path: /^\/import$/, label: '导入工资表' },
  { method: ['DELETE'], path: /^\/employees$/, label: '移除当前工资表' },
  { method: ['POST'], path: /^\/employees\/bind$/, label: '修改收件邮箱' },
  { method: ['POST'], path: /^\/employees\/resolve$/, label: '重新匹配收件邮箱' },
  { method: ['POST'], path: /^\/send$/, label: '提交发送任务' },
  { method: ['POST'], path: /^\/simulate$/, label: '模拟发送' },
  { method: ['POST'], path: /^\/test-slip$/, label: '发送测试工资条' },
  { method: ['POST'], path: /^\/batch$/, label: '保存或确认工资批次' },
  { method: ['POST'], path: /^\/reconcile$/, label: '核对发送结果' },
  { method: ['PUT'], path: /^\/schedule$/, label: '修改预约发送' },
  { method: ['POST'], path: /^\/schedule\/run$/, label: '立即执行预约发送' },
  { method: ['POST'], path: /^\/job\/[^/]+\/cancel$/, label: '中止发送任务' },
  { method: ['DELETE'], path: /^\/contacts$/, label: '删除员工档案' },
  { method: ['POST'], path: /^\/contacts$/, label: '维护员工档案' },
  { method: ['POST'], path: /^\/contacts\/[^/]+\/login$/, label: '维护员工登录账号' },
  { method: ['POST'], path: /^\/departments$/, label: '维护部门' },
  { method: ['POST'], path: /^\/departments\/(?:reviewers|access)$/, label: '维护部门审批设置' },
  { method: ['POST'], path: /^\/attendance\/([^/]+)\/import$/, label: (m) => '导入打卡记录 ' + m[1] },
  { method: ['POST'], path: /^\/attendance\/penalty-rules$/, label: '修改考勤异常扣款规则' },
  { method: ['POST'], path: /^\/attendance\/overtime-config$/, label: '修改加班时长规则' },
  { method: ['POST'], path: /^\/attendance\/([^/]+)$/, label: (m) => '修改考勤 ' + m[1] },
  { method: ['POST'], path: /^\/payroll\/(?:insurance|leave-pay|review-setting)$/, label: '修改计薪规则' },
  { method: ['POST', 'DELETE'], path: /^\/payroll\/profiles(?:\/.*)?$/, label: '维护薪资档案' },
  { path: /^\/payroll\/runs(?:\/.*)?$/, label: '调整工资条' },
  { method: ['POST'], path: /^\/leave\/requests\/[^/]+$/, label: '审批请假申请' },
  { method: ['POST'], path: /^\/overtime\/requests\/[^/]+$/, label: '审批加班申请' },
  { method: ['POST'], path: /^\/leave\/quota-config$/, label: '修改年假额度规则' },
  { method: ['POST'], path: /^\/leave\/quota\/hire-date$/, label: '修改入职日期' },
]

/** 把写请求映射为中文操作名；非敏感接口返回 undefined，不记录 */
export function sensitiveAction(method: string, path: string): string | undefined {
  if (method === 'GET') return undefined
  const clean = path.replace(/\/+$/, '') || '/'
  for (const rule of rules) {
    if (rule.method && !rule.method.includes(method)) continue
    const matched = clean.match(rule.path)
    if (!matched) continue
    return typeof rule.label === 'function' ? rule.label(matched) : rule.label
  }
  return undefined
}

export const roleNames: Record<string, string> = {
  admin: '管理员',
  hr: '人事',
  finance: '财务',
  employee: '员工',
  scheduler: '定时任务',
  guest: '未登录',
}
