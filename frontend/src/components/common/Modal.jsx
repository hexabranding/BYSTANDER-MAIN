import { useEffect } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { X } from 'lucide-react'
import { cn } from '@/utils/cn'
import { useLockBodyScroll } from '@/hooks/useUi'

const sizes = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  full: 'max-w-[min(96vw,72rem)]',
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  size = 'md',
  children,
  footer,
  hideClose = false,
  overlayClassName = 'z-50',
}) {
  useLockBodyScroll(open)

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => e.key === 'Escape' && onClose?.()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])

  return (
    <AnimatePresence mode="wait">
      {open ? (
        <div className={cn('fixed inset-0 flex items-end justify-center p-0 sm:items-center sm:p-4', overlayClassName)}>
            <motion.div
              className="fixed inset-0 bg-[#0B1F2C]/50"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15, ease: 'easeOut' }}
              onClick={onClose}
              aria-hidden="true"
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label={title}
              initial={{ opacity: 0, scale: 0.97, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className={cn(
                'relative z-10 flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-white shadow-raised sm:rounded-2xl transform-gpu will-change-transform',
                sizes[size],
              )}
            >
              <div className="flex items-start justify-between gap-3 border-b border-line bg-gradient-to-r from-mint-50 to-white px-4 py-3.5 sm:gap-4 sm:px-5 sm:py-4">
                <div className="min-w-0 flex-1">
                  <h2 className="font-display text-base font-bold leading-snug text-ink sm:text-lg">{title}</h2>
                  {subtitle ? <p className="mt-1 text-xs leading-relaxed text-muted sm:text-sm">{subtitle}</p> : null}
                </div>
                {!hideClose ? (
                  <button
                    type="button"
                    onClick={onClose}
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted transition hover:bg-slate-100 hover:text-ink"
                    aria-label="Close dialog"
                  >
                    <X className="h-4.5 w-4.5" size={18} />
                  </button>
                ) : null}
              </div>
              <div className="thin-scrollbar flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5 sm:py-5">{children}</div>
              {footer ? <div className="border-t border-line bg-slate-50/80 px-4 py-3.5 sm:px-5 sm:py-4">{footer}</div> : null}
            </motion.div>
          </div>
      ) : null}
    </AnimatePresence>
  )
}

export default Modal
