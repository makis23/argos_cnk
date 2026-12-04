// apps/client/src/App.tsx
import { ModuleStateProvider } from '@/contexts/ModuleStateContext';
import { RouterProvider } from 'react-router-dom';
import { router } from './routes';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { ModuleRegistryProvider } from '@/contexts/ModuleRegistryContext';
import { BaseFiltersProvider } from '@/contexts/BaseFiltersContext';
import { SessionExpiredPrompt } from '@/components/app/SessionExpiredPrompt';

export const App = () => {
  return (
    <ThemeProvider>
      <SessionExpiredPrompt />
      <ModuleRegistryProvider>
        <BaseFiltersProvider>
          <ModuleStateProvider>
            <RouterProvider router={router} />
          </ModuleStateProvider>
        </BaseFiltersProvider>
      </ModuleRegistryProvider>
    </ThemeProvider>
  );
};

export default App;