import type { FC, ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../context/AuthContext';
import { sanitizeRedirectPath } from '../../../utils/redirect';
import { Loader2 } from 'lucide-react';

interface PublicRouteProps {
  children: ReactNode;
}

const PublicRoute: FC<PublicRouteProps> = ({ children }) => {
  const auth = useAuth();
  const [searchParams] = useSearchParams();
  const redirectTarget = sanitizeRedirectPath(searchParams.get('redirect'), '/');

  if (!auth.isInitialized) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#020814]">
        <Loader2 className="w-8 h-8 animate-spin text-cyan-400" />
      </div>
    );
  }

  // If user is already authenticated, redirect to safe internal target or home
  if (auth.isAuthenticated && auth.user) {
    return <Navigate to={redirectTarget} replace />;
  }

  return <>{children}</>;
};

export default PublicRoute;
