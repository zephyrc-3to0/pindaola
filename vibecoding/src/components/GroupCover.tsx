import type { ArtistGroup } from '../types'
import { cn } from './UI'

/**
 * 团体封面。
 * 有封面图时展示图片（演示数据为内嵌 SVG），没有时按团体主色生成渐变封面，
 * 保证首页卡片与团体主页的封面区域始终有稳定的视觉块。
 */
export function GroupCover({
  group,
  className,
  label = '团体封面',
}: {
  group: ArtistGroup
  className?: string
  label?: string
}) {
  if (group.cover) {
    return (
      <img
        src={group.cover}
        alt={`${group.name} ${label}`}
        className={cn('block h-full w-full object-cover', className)}
      />
    )
  }

  return (
    <div
      className={cn('relative flex items-end overflow-hidden', className)}
      style={{ backgroundImage: `linear-gradient(135deg, ${group.color}33 0%, #E9E0D4 72%)` }}
      role="img"
      aria-label={`${group.name} ${label}`}
    >
      <span
        className="absolute inset-0 grid place-items-center font-serif text-4xl font-semibold text-bark/25"
        aria-hidden="true"
      >
        {group.shortName.slice(0, 2)}
      </span>
    </div>
  )
}
