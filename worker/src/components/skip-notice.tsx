// 「管理しない曲」の再生リストの状態：最後に中身を記録した日時と、空にしてよいか
import { Ban, ExternalLink } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';

export type SkipStatus = {
  name: string;
  playlistUrl: string | null;
  checkedAt: string | null;
  checkedCount: number;
  recorded: number;
} | null;

export function SkipNotice({ skip, className }: { skip: SkipStatus; className?: string }) {
  if (!skip) return null;
  return (
    <Alert className={className}>
      <Ban />
      <AlertTitle>「{skip.name}」の再生リスト</AlertTitle>
      <AlertDescription>
        {skip.checkedAt ? (
          <p>
            最終確認 <b>{skip.checkedAt}</b>（日本時間）：この時点で入っていた {skip.checkedCount} 曲は確認済みです（管理している再生リストにも入っていた曲は記録せず、「要確認」に出しています）。
            {skip.checkedCount > 0 ? 'それまでに入れた曲は、再生リストから消して空にしてかまいません。' : ''}
            それより後に入れた曲は、次の同期で記録されるまで残してください。
          </p>
        ) : (
          <p>まだ中身を記録していません（次の同期で記録します）。記録されるまで、再生リストの曲は消さないでください。</p>
        )}
        <p>
          記録済み {skip.recorded} 曲（追加の提案・未仕分け・手動で追加の対象から外しています）。
          {skip.playlistUrl && (
            <a href={skip.playlistUrl} className="ml-1 inline-flex items-center gap-1 underline underline-offset-4">
              再生リストを開く <ExternalLink className="size-3" />
            </a>
          )}
        </p>
      </AlertDescription>
    </Alert>
  );
}
