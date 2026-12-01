/**
 * V2.2 群聊自动同步。
 *
 * 重要拼车进程节点、收款、信息收集与邮寄状态会由系统**以车主身份**发到本车群聊，
 * 让所有成员在同一个地方看到进度，不必各自去翻站内通知。
 *
 * 约定：
 * - 公告的 userId 固定为本车车主，界面据此展示为「群公告」卡片；
 * - 公告是只读的，成员不能编辑或删除，只能查看；
 * - 没有成员时不必建群：此时公告没有受众，直接跳过；
 * - 公告追加在消息列表末尾，sentAt 与业务事件时间一致，便于排序。
 */
import type { AppData, Carpool, Chat, ChatMessage } from '../types'
import { uid } from '../utils'

/** 本车是否已经有群聊受众（除车主外的占位成员） */
export function hasChatAudience(carpool: Carpool | undefined) {
  if (!carpool) return false
  return carpool.positions.some((slot) => slot.occupantId && slot.occupantId !== carpool.ownerId)
}

/** 创建本车群聊；首个成员占位时使用 */
export function createChatForCarpool(carpool: Carpool, at: string): Chat {
  return {
    id: uid('chat'),
    carpoolId: carpool.id,
    name: `${carpool.productName}拼车群`,
    announcement: '群聊已自动创建。车主会在这里同步下单、到货和发货进度，请大家留意群消息。',
    messages: [{
      id: uid('msg'),
      userId: carpool.ownerId,
      content: '首位车员已成功占位，群聊已自动创建。后续成功占位的车员会自动加入本群。',
      sentAt: at,
      system: true,
    }],
    createdAt: at,
  }
}

/** 取得本车群聊；不存在时按需创建 */
export function ensureChat(
  data: AppData,
  carpoolId: string,
  at = new Date().toISOString(),
): { data: AppData; chat: Chat; created: boolean } {
  const existing = data.chats.find((chat) => chat.carpoolId === carpoolId)
  if (existing) return { data, chat: existing, created: false }
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return { data, chat: undefined as unknown as Chat, created: false }
  const chat = createChatForCarpool(carpool, at)
  return { data: { ...data, chats: [chat, ...data.chats] }, chat, created: true }
}

/**
 * 以车主身份把一条流程公告追加到本车群聊。
 * 车次不存在、没有成员或内容为空时不做任何改动。
 */
export function postOwnerNotice(
  data: AppData,
  carpoolId: string,
  content: string,
  at = new Date().toISOString(),
): AppData {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return data
  const trimmed = content.trim()
  if (!trimmed) return data

  const existing = data.chats.find((chat) => chat.carpoolId === carpoolId)
  if (!existing && !hasChatAudience(carpool)) return data

  const { data: withChat, chat } = existing
    ? { data, chat: existing }
    : ensureChat(data, carpoolId, at)

  const message: ChatMessage = {
    id: uid('msg'),
    userId: carpool.ownerId,
    content: trimmed,
    sentAt: at,
    notice: true,
  }

  return {
    ...withChat,
    chats: withChat.chats.map((item) => (
      item.id === chat.id ? { ...item, messages: [...item.messages, message] } : item
    )),
  }
}

/** 群聊中的流程公告（按时间倒序，最新在前） */
export function ownerNoticesOf(chat: Chat | undefined) {
  if (!chat) return []
  return chat.messages
    .filter((message) => message.notice)
    .sort((a, b) => b.sentAt.localeCompare(a.sentAt))
}
