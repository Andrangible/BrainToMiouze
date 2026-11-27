import type { ToolCallLog } from '../agent/agent'

export interface HistoryItem {
  id: number
  command: string
  status: 'done' | 'failed'
  summary: string
  warnings: string[]
  calls: ToolCallLog[]
  provider: string
  selection?: string
}
