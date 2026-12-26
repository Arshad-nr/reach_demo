import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

interface MotionPauseContextValue {
  isMotionPaused: boolean;
  pauseMotion: (reason: string) => void;
  resumeMotion: (reason: string) => void;
}

const MotionPauseContext = createContext<MotionPauseContextValue>({
  isMotionPaused: false,
  pauseMotion: () => undefined,
  resumeMotion: () => undefined,
});

export const MotionPauseProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [reasons, setReasons] = useState<string[]>([]);

  const pauseMotion = useCallback((reason: string) => {
    setReasons((prev) => (prev.includes(reason) ? prev : [...prev, reason]));
  }, []);

  const resumeMotion = useCallback((reason: string) => {
    setReasons((prev) => prev.filter((item) => item !== reason));
  }, []);

  const value = useMemo<MotionPauseContextValue>(
    () => ({
      isMotionPaused: reasons.length > 0,
      pauseMotion,
      resumeMotion,
    }),
    [reasons.length, pauseMotion, resumeMotion],
  );

  return (
    <MotionPauseContext.Provider value={value}>
      {children}
    </MotionPauseContext.Provider>
  );
};

export function useMotionPause(): MotionPauseContextValue {
  return useContext(MotionPauseContext);
}
