import { useEffect, useState } from 'react';
import { poyoSound } from '../audio/poyoSoundEngine';

interface AmbientToggleProps {
  compact?: boolean;
}

export function AmbientToggle({ compact = false }: AmbientToggleProps) {
  const [state, setState] = useState(() => poyoSound.getState());

  useEffect(() => {
    return poyoSound.subscribe(setState);
  }, []);

  const handleToggle = () => {
    poyoSound.toggleAmbient();
  };

  return (
    <button
      type="button"
      onClick={handleToggle}
      title={
        state.ambient
          ? 'Mute D-Lydian ambient soundscape'
          : 'Play subtle D-Lydian ambient soundscape'
      }
      aria-pressed={state.ambient}
      className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#6b6b66] hover:text-[#141413] cursor-pointer select-none"
    >
      <span className="inline-flex items-end gap-[2px] h-2.5" aria-hidden="true">
        <span
          className={`w-[2px] bg-current transition-all duration-300 ${
            state.ambient ? 'h-2.5 animate-pulse' : 'h-1 opacity-50'
          }`}
        />
        <span
          className={`w-[2px] bg-current transition-all duration-300 ${
            state.ambient ? 'h-1.5 animate-pulse [animation-delay:150ms]' : 'h-1 opacity-50'
          }`}
        />
        <span
          className={`w-[2px] bg-current transition-all duration-300 ${
            state.ambient ? 'h-2 animate-pulse [animation-delay:300ms]' : 'h-1 opacity-50'
          }`}
        />
      </span>
      <span className={state.ambient ? 'text-[#141413] underline underline-offset-4' : ''}>
        {compact ? (state.ambient ? 'ambient' : 'sound') : state.ambient ? 'ambient on' : 'ambient off'}
      </span>
    </button>
  );
}
