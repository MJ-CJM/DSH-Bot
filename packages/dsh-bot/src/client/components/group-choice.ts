import type { SelectHTMLAttributes } from 'react';

/** A single choice in a group draft. On desktop a native popup can take
 * focus without applying the highlighted option. Navigate the closed field
 * directly, leaving pointer, Space, typeahead and modified keys to the Host. */
export function groupChoice(onValueChange: (value: string) => void): SelectHTMLAttributes<HTMLSelectElement> {
  return {
    onChange: event => onValueChange(event.currentTarget.value),
    onKeyDown: event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.metaKey || event.altKey ||
          event.ctrlKey || event.shiftKey) return;
      const { key, currentTarget: select } = event;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key) || select.matches(':disabled')) return;
      const step = key === 'ArrowDown' || key === 'Home' ? 1 : -1;
      const start = key === 'Home' ? 0 : key === 'End' ? select.options.length - 1 : select.selectedIndex + step;
      event.preventDefault();
      for (let i = start; i >= 0 && i < select.options.length; i += step) {
        const option = select.options[i];
        if (!option || option.disabled || option.hidden || option.closest('optgroup[disabled], optgroup[hidden]')) continue;
        if (option.value !== select.value) onValueChange(option.value);
        break;
      }
    },
  };
}
