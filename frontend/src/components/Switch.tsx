import React from 'react';

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  description?: string;
}

export const Switch: React.FC<SwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  label,
  description,
}) => {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`inline-flex items-center justify-between gap-3 text-left select-none ${
        label ? 'w-full' : ''
      } ${disabled ? 'opacity-40 pointer-events-none' : 'cursor-pointer'}`}
    >
      {label && (
        <span className="min-w-0">
          <span className="block text-xs font-medium leading-snug">{label}</span>
          {description && (
            <span style={{ color: 'var(--oc-muted)' }} className="block text-[11px] mt-0.5">
              {description}
            </span>
          )}
        </span>
      )}
      <span className="oc-switch" data-checked={checked ? 'true' : 'false'}>
        <span className="oc-switch-thumb" />
      </span>
    </button>
  );
};
