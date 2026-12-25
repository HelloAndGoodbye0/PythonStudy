export const minPasswordLength = 8
export const maxPasswordLength = 128
export const passwordHint = `${minPasswordLength} 到 ${maxPasswordLength} 个字符`

export function validEmployeePassword(value: unknown): value is string {
  return typeof value === 'string' && value.length >= minPasswordLength && value.length <= maxPasswordLength
}
