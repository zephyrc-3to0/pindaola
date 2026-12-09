/**
 * 成员英文代号 → 中文名 全站统一映射（D33 实体化专项）。
 *
 * 唯一权威来源：JENO 统一为「帝努」（不得再用「诺诺」）。
 * 推荐卡 / 热力图 / 任何展示成员名的地方都应引用此表，避免多处重复硬编码。
 */
export const MEMBER_CN: Record<string, string> = {
  RENJUN: '仁俊',
  JENO: '帝努',
  HAECHAN: '楷灿',
  JAEMIN: '渽民',
  CHENLE: '辰乐',
  JISUNG: '志晟',
  MARK: '马克',
  NINGNING: '宁宁',
  KARINA: '柳智敏',
  DOYOUNG: '道英',
  JAEHYUN: '在玹',
  YUTA: '悠太',
  TAEIL: '泰一',
  JOHNNY: '徐英浩',
  WINWIN: '思成',
}

/** 英文代号 → 中文名；未知代号原样返回，空值返回空串。 */
export function memberCn(member?: string | null): string {
  if (!member) return ''
  return MEMBER_CN[member] ?? member
}
