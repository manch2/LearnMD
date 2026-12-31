import React, { useEffect, useState } from 'react';
import { type PluginSlotName, useLearnMD } from '@learnmd/core';

export interface PluginSlotProps {
  slot: PluginSlotName;
  slotProps?: Record<string, unknown>;
  className?: string;
}

export function PluginSlot({ slot, slotProps = {}, className = '' }: PluginSlotProps) {
  const learnmd = useLearnMD() as any;
  const { plugins, ready } = learnmd;
  const [, setLoaded] = useState(false);

  // Plugins may register components asynchronously: render again once loaded.
  useEffect(() => {
    let cancelled = false;
    ready?.then(
      () => {
        if (!cancelled) setLoaded(true);
      },
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, [ready]);

  const registrations = typeof plugins?.getSlotComponents === 'function' ? plugins.getSlotComponents(slot) : [];

  if (!registrations || registrations.length === 0) {
    return null;
  }

  return (
    <div className={className}>
      {registrations.map((registration: any) => {
        const Component = registration.component as React.ComponentType<Record<string, unknown>>;
        if (!Component) {
          return null;
        }

        return <Component key={`${slot}-${registration.name}`} {...slotProps} />;
      })}
    </div>
  );
}

export default PluginSlot;
