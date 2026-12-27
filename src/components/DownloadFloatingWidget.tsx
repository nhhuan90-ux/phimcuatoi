import { Download, CheckCircle2, AlertTriangle, Maximize2, X, Loader2 } from 'lucide-react';
import { useDownload } from '../contexts/DownloadContext';
import { formatBytes, formatDuration } from '../utils/downloader';

export default function DownloadFloatingWidget() {
  const { isModalOpen, isMinimized, activeJob, restoreModal, cancelDownload, dismissWidget } =
    useDownload();

  if (isModalOpen || !isMinimized || !activeJob) return null;

  const { progress, movieName, episodeName } = activeJob;
  const isBusy = progress.status === 'downloading' || progress.status === 'saving';
  const isDone = progress.status === 'completed';
  const isError = progress.status === 'error';
  const isCancelled = progress.status === 'cancelled';

  return (
    <div className="fixed bottom-4 right-4 z-[115] w-[calc(100vw-2rem)] max-w-xs sm:max-w-sm">
      <div
        className={`rounded-2xl border backdrop-blur-md shadow-2xl shadow-black/80 overflow-hidden transition-all ${
          isDone
            ? 'bg-[#0f1f18]/95 border-emerald-600/60'
            : isError
            ? 'bg-[#221214]/95 border-red-600/60'
            : 'bg-[#141418]/95 border-gray-700/80'
        }`}
      >
        <div className="p-3 flex items-center gap-3">
          {/* Status Icon */}
          <button
            type="button"
            data-focusable="true"
            onClick={restoreModal}
            className="flex items-center gap-3 min-w-0 flex-grow text-left cursor-pointer focus:outline-none group"
            title="Mở lại khung tải phim"
          >
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
                isDone
                  ? 'bg-emerald-500/20 text-emerald-400'
                  : isError
                  ? 'bg-red-500/20 text-red-400'
                  : 'bg-red-600/20 text-red-400'
              }`}
            >
              {isBusy ? (
                <Loader2 size={20} className="animate-spin" />
              ) : isDone ? (
                <CheckCircle2 size={20} />
              ) : isError || isCancelled ? (
                <AlertTriangle size={20} />
              ) : (
                <Download size={20} />
              )}
            </div>

            <div className="min-w-0 flex-grow">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-white truncate group-hover:text-red-400 transition-colors">
                  {isDone
                    ? 'Tải xong!'
                    : isError
                    ? 'Tải thất bại'
                    : isCancelled
                    ? 'Đã hủy tải'
                    : progress.status === 'saving'
                    ? 'Đang lưu file...'
                    : `Đang tải ${progress.percent}%`}
                </p>
                {isBusy && (
                  <span className="text-[11px] font-semibold text-gray-300 shrink-0">
                    {formatBytes(progress.speedBytesPerSec)}/s
                  </span>
                )}
              </div>

              <p className="text-[11px] text-gray-400 truncate mt-0.5">
                {movieName}
                {episodeName && episodeName.toLowerCase() !== 'full' ? ` - ${episodeName}` : ''}
              </p>

              {isBusy && (
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="flex-grow h-1.5 bg-gray-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-red-600 to-red-400 transition-all duration-200 rounded-full"
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>
                  <span className="text-[10px] text-gray-400 shrink-0">
                    ~{formatDuration(progress.etaSeconds)}
                  </span>
                </div>
              )}
            </div>
          </button>

          {/* Action buttons */}
          <div className="flex items-center gap-1 flex-shrink-0">
            <button
              type="button"
              data-focusable="true"
              onClick={restoreModal}
              className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              title="Mở rộng khung tải"
            >
              <Maximize2 size={15} />
            </button>
            <button
              type="button"
              data-focusable="true"
              onClick={() => {
                if (isBusy) {
                  cancelDownload();
                } else {
                  dismissWidget();
                }
              }}
              className="p-1.5 rounded-lg text-gray-400 hover:text-red-400 hover:bg-white/10 transition-colors cursor-pointer"
              title={isBusy ? 'Hủy tải xuống' : 'Đóng thông báo'}
            >
              <X size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
