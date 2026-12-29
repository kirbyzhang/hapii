import { useCallback, useEffect } from 'react'

function preventDefault(event: Event) {
    event.preventDefault()
}

// Only the zoom surface needs a blocking wheel listener. A window listener
// forces ordinary transcript scrolling to wait for the main thread too.
export function useWheelZoomRef(zoomBy: (delta: number) => void, step: number) {
    return useCallback((element: HTMLDivElement | null) => {
        if (!element) return
        const onWheel = (event: WheelEvent) => {
            event.preventDefault()
            zoomBy(event.deltaY < 0 ? step : -step)
        }
        element.addEventListener('wheel', onWheel, { passive: false })
        return () => element.removeEventListener('wheel', onWheel)
    }, [zoomBy, step])
}

/** Blocks touch pinch zoom of the app shell; Ctrl+wheel and Ctrl +/-/0 stay with the browser. */
export function usePageZoomGuard(): void {
    useEffect(() => {
        document.addEventListener('gesturestart', preventDefault, { passive: false })
        document.addEventListener('gesturechange', preventDefault, { passive: false })
        document.addEventListener('gestureend', preventDefault, { passive: false })

        return () => {
            document.removeEventListener('gesturestart', preventDefault)
            document.removeEventListener('gesturechange', preventDefault)
            document.removeEventListener('gestureend', preventDefault)
        }
    }, [])
}
