import { useEffect, useRef, useState, Suspense } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

let uploadPrefetched = false
function prefetchUpload() {
  if (uploadPrefetched) return
  uploadPrefetched = true
  void import('../../pages/UploadPage')
}

function Navigation() {
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const { pathname } = useLocation()

  return (
    <header className="site-header">
      <div className="page-width header-content">
        <Link className="wordmark" to="/" aria-label="Andaaz Se home">
          Andaaz<span>Se</span>
        </Link>
        <div
          className="navigation"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && open) {
              setOpen(false)
              toggle.current?.focus()
            }
          }}
        >
          <Button
            ref={toggle}
            variant="neutral"
            className="menu-toggle md:hidden"
            aria-expanded={open}
            aria-controls="primary-navigation"
            onClick={() => setOpen(!open)}
          >
            {open ? 'Close' : 'Menu'}
          </Button>
          <nav
            id="primary-navigation"
            className={`primary-navigation${open ? ' is-open' : ''}`}
            aria-label="Main navigation"
          >
            <Button
              render={
                <NavLink
                  to="/"
                  end
                  onClick={() => {
                    setOpen(false)
                    toggle.current?.focus()
                  }}
                />
              }
              nativeButton={false}
              variant={pathname === '/' ? 'default' : 'neutral'}
            >
              Home
            </Button>
            <Button
              render={
                <NavLink
                  to="/upload"
                  onFocus={prefetchUpload}
                  onMouseEnter={prefetchUpload}
                  onPointerDown={prefetchUpload}
                  onClick={() => {
                    setOpen(false)
                    toggle.current?.focus()
                  }}
                />
              }
              nativeButton={false}
              variant={pathname.startsWith('/upload') ? 'default' : 'neutral'}
            >
              Upload video
            </Button>
          </nav>
        </div>
      </div>
    </header>
  )
}

export default function AppLayout() {
  const { pathname } = useLocation()
  const main = useRef<HTMLElement>(null)
  const previousPath = useRef(pathname)

  useEffect(() => {
    if (previousPath.current !== pathname) {
      main.current?.focus()
      window.scrollTo(0, 0)
      previousPath.current = pathname
    }
  }, [pathname])

  useEffect(() => {
    const w = window as Window & {
      requestIdleCallback?: (
        cb: () => void,
        opts?: { timeout: number },
      ) => number
      cancelIdleCallback?: (id: number) => void
    }
    const id = w.requestIdleCallback
      ? w.requestIdleCallback(
          () => {
            void import('../../pages/UploadPage')
          },
          { timeout: 1500 },
        )
      : window.setTimeout(() => {
          void import('../../pages/UploadPage')
        }, 800)
    return () => {
      if (w.cancelIdleCallback) w.cancelIdleCallback(id)
      else window.clearTimeout(id)
    }
  }, [])

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <Navigation />
      <main
        id="main-content"
        ref={main}
        tabIndex={-1}
        className="page-width page-content"
      >
        <Suspense
          fallback={
            <div className="space-y-6 min-h-[70dvh]" aria-hidden="true">
              <Skeleton className="h-6 w-40" />
              <Skeleton className="h-16 w-full max-w-[900px]" />
              <Skeleton className="h-20 w-full max-w-[700px]" />
              <div className="grid gap-4 md:grid-cols-3 pt-4">
                <Skeleton className="h-40 w-full" />
                <Skeleton className="h-40 w-full" />
                <Skeleton className="h-40 w-full" />
              </div>
            </div>
          }
        >
          <Outlet />
        </Suspense>
      </main>
      <footer className="site-footer">
        <div className="page-width footer-content">
          <Link to="/" className="footer-brand">
            Andaaz<span>Se</span>
          </Link>
          <p>From footage to flavour.</p>
        </div>
      </footer>
    </div>
  )
}
