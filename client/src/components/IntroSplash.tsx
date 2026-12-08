import { useEffect, useState } from 'react';

interface IntroSplashProps {
  onComplete: () => void;
}

export function IntroSplash({ onComplete }: IntroSplashProps) {
  const [fadingOut, setFadingOut] = useState(false);

  useEffect(() => {
    const fadeTimer = setTimeout(() => setFadingOut(true), 2550);
    const doneTimer = setTimeout(() => onComplete(), 3000);
    return () => {
      clearTimeout(fadeTimer);
      clearTimeout(doneTimer);
    };
  }, [onComplete]);

  return (
    <div className={`intro-splash ${fadingOut ? 'fade-out' : ''}`} aria-label="Welcome">
      <div className="intro-glow" />
      <div className="intro-card">
        <div className="intro-kicker">YT Transcripta</div>
        <h1 className="intro-name">Aashki kumar yadav</h1>
        <div className="intro-line">
          <div className="intro-line-fill" />
        </div>
        <p className="intro-sub">Universal Multilingual Transcript Engine</p>
      </div>
    </div>
  );
}
