import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { cn } from '@/utils/cn'
import { EmptyState, TableSkeleton } from './States'

export function DataTable({
  columns,
  data,
  keyExtractor = (row, i) => row.id ?? i,
  onRowClick,
  loading = false,
  emptyTitle = 'No records found',
  emptyDescription = 'Try adjusting your filters or search terms.',
  emptyIcon,
  className,
  dense = false,
  initialSort,
}) {
  const [sort, setSort] = useState(initialSort || null)

  const sorted = useMemo(() => {
    if (!sort) return data
    const { key, dir } = sort
    return [...data].sort((a, b) => {
      const av = a[key]
      const bv = b[key]
      if (av === bv) return 0
      if (av === null || av === undefined) return 1
      if (bv === null || bv === undefined) return -1
      const result = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv))
      return dir === 'asc' ? result : -result
    })
  }, [data, sort])

  const toggleSort = (key) => {
    setSort((prev) => (prev?.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))
  }

  if (loading) return <TableSkeleton rows={5} cols={Math.min(columns.length, 6)} />
  if (!data?.length) return <EmptyState title={emptyTitle} description={emptyDescription} icon={emptyIcon} />

  return (
    <div
      className={cn(
        'overflow-hidden rounded-2xl border border-primary-100/90 bg-white shadow-[0_12px_34px_-22px_rgba(15,118,110,0.32)] ring-1 ring-slate-900/[0.03]',
        className,
      )}
    >
      <div className="h-1 w-full bg-gradient-to-r from-primary-600 via-primary-400 to-accent-400" aria-hidden="true" />
      <div className="thin-scrollbar overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-left">
          <thead>
            <tr className="border-b border-primary-100 bg-gradient-to-r from-primary-50/95 via-mint-50 to-accent-50/75">
              {columns.map((col) => {
                const sortKey = col.sortKey || col.key
                const isSorted = sort?.key === sortKey
                return (
                  <th
                    key={col.key}
                    scope="col"
                    className={cn(
                      'px-4 text-[11px] font-bold uppercase tracking-wider text-primary-900/75',
                      dense ? 'py-2.5' : 'py-3.5',
                      col.align === 'right' && 'text-right',
                      col.align === 'center' && 'text-center',
                    )}
                    style={col.width ? { width: col.width } : undefined}
                  >
                    {col.sortable === false ? (
                      col.header
                    ) : (
                      <button
                        type="button"
                        onClick={() => toggleSort(sortKey)}
                        className={cn(
                          'group/sort inline-flex items-center gap-1.5 rounded-lg px-2 py-1 -mx-2 -my-1 uppercase tracking-wider transition-all duration-150',
                          isSorted
                            ? 'bg-primary-600 text-white shadow-xs'
                            : 'text-primary-900/75 hover:bg-primary-100/80 hover:text-primary-800',
                          col.align === 'right' && 'flex-row-reverse',
                        )}
                      >
                        {col.header}
                        {isSorted ? (
                          sort.dir === 'asc' ? (
                            <ArrowUp className="h-3 w-3 text-white" />
                          ) : (
                            <ArrowDown className="h-3 w-3 text-white" />
                          )
                        ) : (
                          <ArrowUpDown className="h-3 w-3 text-primary-500/60 transition-colors group-hover/sort:text-primary-700" />
                        )}
                      </button>
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {sorted.map((row, index) => (
              <tr
                key={keyExtractor(row, index)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={cn(
                  'group odd:bg-white even:bg-slate-50/45 transition-colors duration-150 hover:bg-gradient-to-r hover:from-primary-50/70 hover:via-mint-50/80 hover:to-accent-50/40',
                  onRowClick && 'cursor-pointer',
                )}
              >
                {columns.map((col, ci) => (
                  <td
                    key={col.key}
                    className={cn(
                      'align-middle text-sm text-ink-soft',
                      dense ? 'px-4 py-2.5' : 'px-4 py-3.5',
                      col.align === 'right' && 'text-right',
                      col.align === 'center' && 'text-center',
                      ci === 0 && 'group-hover:shadow-[inset_3.5px_0_0_0_var(--color-primary-500)]',
                      col.className,
                    )}
                  >
                    {col.render ? col.render(row, index) : row[col.key]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export default DataTable
