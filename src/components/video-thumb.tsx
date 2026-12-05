// サムネイル。押すとその場で埋め込み再生に切り替わる
import { Play } from 'lucide-react';
import { useState } from 'react';

export function VideoThumb({ id, title }: { id: string; title: string }) {
  const [playing, setPlaying] = useState(false);
  if (playing) {
    return (
      <iframe
        className="aspect-video w-full rounded-md border-0 sm:w-80"
        src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&playsinline=1&rel=0`}
        allow="autoplay; encrypted-media; picture-in-picture"
        allowFullScreen
        title={title}
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => setPlaying(true)}
      aria-label={`再生: ${title}`}
      className="group relative aspect-video w-full shrink-0 overflow-hidden rounded-md bg-black sm:w-40"
    >
      <img loading="lazy" alt="" src={`https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`} className="size-full object-cover opacity-90 transition-opacity group-hover:opacity-100" />
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="flex size-10 items-center justify-center rounded-full bg-black/60 text-white">
          <Play className="size-5 fill-current" />
        </span>
      </span>
    </button>
  );
}
