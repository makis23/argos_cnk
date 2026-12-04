// apps/client/src/modules/dev-tools/search-term-grader/SearchTermGraderPage.tsx
import React from 'react';
import { SearchTermGraderProvider } from './contexts/SearchTermGraderContext';
import SearchTermGraderContent from './components/SearchTermGraderContent';

const SearchTermGraderPage: React.FC = () => {
  return (
    <SearchTermGraderProvider>
      <div className="space-y-md-2">
        <SearchTermGraderContent />
      </div>
    </SearchTermGraderProvider>
  );
};

export default SearchTermGraderPage;