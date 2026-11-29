import React, { useId } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Check, ChevronDown, X } from 'lucide-react';

export default function ActionSheet({ isOpen, onClose, title, children, options = [] }) {
  const titleId = useId();
  const handleSelect = (option) => {
    option.onSelect?.();
    onClose();
  };
  // A sheet opened from inside another sheet (the meal type in Add Meal)
  // sits inside that sheet's backdrop, whose click closes it. React bubbles
  // through the component tree, so picking a meal type closed Add Meal too.
  const keep = (handler) => (e) => { e.stopPropagation(); handler?.(e); };

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {/* Backdrop */}
          <motion.div
            className="fixed inset-0 z-40"
            style={{ backgroundColor: 'rgba(0, 0, 0, 0.4)' }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={keep(onClose)}
          />

          {/* Sheet */}
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby={title ? titleId : undefined}
            onClick={keep()}
            className="fixed bottom-0 left-0 right-0 z-50 rounded-t-3xl max-w-lg mx-auto"
            style={{
              backgroundColor: 'var(--gf-bg-surface)',
              paddingBottom: 'env(safe-area-inset-bottom)'
            }}
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 30, stiffness: 300 }}
          >
            {/* Handle bar */}
            <div className="flex justify-center pt-3 pb-4">
              <div className="w-12 h-1 rounded-full" style={{ backgroundColor: 'var(--gf-border)' }} />
            </div>

            {/* Header */}
            {(title || !options.length) && (
              <div className="px-6 pb-4 flex items-center justify-between">
                <h2 id={titleId} className="font-heading font-black text-lg" style={{ color: 'var(--gf-text-primary)' }}>
                  {title}
                </h2>
                <button type="button" onClick={onClose} className="p-1" aria-label="Close">
                  <X size={20} aria-hidden="true" style={{ color: 'var(--gf-text-secondary)' }} />
                </button>
              </div>
            )}

            {/* Custom content */}
            {children ? (
              <div className="px-6 pb-6 max-h-96 overflow-y-auto">
                {children}
              </div>
            ) : null}

            {/* Options list. The chosen option is gold as TEXT, so it takes
                --gf-gold-text: the fill colour was 1.9:1 on the light theme. */}
            {options.length > 0 && (
              <div className="px-6 pb-6 max-h-96 overflow-y-auto space-y-2">
                {options.map((option, idx) => (
                  <button
                    key={idx}
                    type="button"
                    aria-pressed={!!option.selected}
                    onClick={() => handleSelect(option)}
                    className="w-full px-4 py-3 rounded-xl font-body text-sm font-medium text-left transition-all active:scale-95"
                    style={{
                      backgroundColor: 'var(--gf-bg-elevated)',
                      color: option.selected ? 'var(--gf-gold-text)' : 'var(--gf-text-primary)',
                      border: option.selected ? '1px solid var(--gf-gold)' : '1px solid var(--gf-border)',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span>{option.label}</span>
                      {option.selected && (
                        <Check size={13} strokeWidth={2.6} aria-hidden="true" />
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

export function SelectTrigger({ value, label, icon: Icon, onClick, disabled = false }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-haspopup="dialog"
      // The visible text is the value alone; the name also says what it sets.
      aria-label={value && label ? `${label}: ${value}` : undefined}
      className="w-full px-4 py-3 rounded-xl font-body text-sm outline-none text-left flex items-center justify-between"
      style={{
        backgroundColor: 'var(--gf-bg-elevated)',
        color: 'var(--gf-text-primary)',
        border: '1px solid var(--gf-border)',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <span>{value || label}</span>
      {Icon
        ? <Icon size={16} aria-hidden="true" style={{ color: 'var(--gf-text-secondary)' }} />
        : <ChevronDown size={16} aria-hidden="true" style={{ color: 'var(--gf-text-secondary)' }} />}
    </button>
  );
}
