import { renderHook, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useUser } from './useUser';
import * as api from '../services/api';
import type { UserProfile } from '../types/user';

// Mock the API module
vi.mock('../services/api');

// Mock the logger
vi.mock('../utils/logging', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
  },
}));

describe('useUser', () => {
  const mockUserProfile: UserProfile = {
    id: 'test-user-id',
    email: 'test@example.com',
    displayName: 'Test User',
    userType: 'grower',
    onboardingCompleted: true,
    subscription: { tier: 'free' },
    growerProfile: {
      homeZone: '8a',
      address: '123 Main St, Springfield, IL',
      geoKey: '9q8yy9',
      lat: 37.7749,
      lng: -122.4194,
      shareRadiusMiles: 5.0,
      isOrganization: false,
      units: 'imperial',
      locale: 'en-US',
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should fetch user profile on mount', async () => {
    vi.mocked(api.getMe).mockResolvedValue(mockUserProfile);

    const { result } = renderHook(() => useUser());

    // Initially loading
    expect(result.current.isLoading).toBe(true);
    expect(result.current.user).toBeNull();
    expect(result.current.error).toBeNull();

    // Wait for the fetch to complete
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // Should have user data
    expect(result.current.user).toEqual(mockUserProfile);
    expect(result.current.error).toBeNull();
    expect(api.getMe).toHaveBeenCalledTimes(1);
  });

  it('should include onboardingCompleted and userType in response', async () => {
    vi.mocked(api.getMe).mockResolvedValue(mockUserProfile);

    const { result } = renderHook(() => useUser());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.user?.onboardingCompleted).toBe(true);
    expect(result.current.user?.userType).toBe('grower');
  });

  it('should include growerProfile when user is a grower', async () => {
    vi.mocked(api.getMe).mockResolvedValue(mockUserProfile);

    const { result } = renderHook(() => useUser());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.user?.growerProfile).toBeDefined();
    expect(result.current.user?.growerProfile?.homeZone).toBe('8a');
    expect(result.current.user?.growerProfile?.shareRadiusMiles).toBe(5.0);
    expect(result.current.user?.growerProfile?.isOrganization).toBe(false);
  });

  it('should handle incomplete onboarding', async () => {
    const incompleteUser: UserProfile = {
      ...mockUserProfile,
      userType: null,
      onboardingCompleted: false,
      growerProfile: null,
    };

    vi.mocked(api.getMe).mockResolvedValue(incompleteUser);

    const { result } = renderHook(() => useUser());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.user?.onboardingCompleted).toBe(false);
    expect(result.current.user?.userType).toBeNull();
    expect(result.current.user?.growerProfile).toBeNull();
  });

  it('should handle API errors', async () => {
    const apiError = new api.ApiError('Failed to fetch user', 500, 'correlation-id');
    vi.mocked(api.getMe).mockRejectedValue(apiError);

    const { result } = renderHook(() => useUser());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.user).toBeNull();
    expect(result.current.error).toBeDefined();
    expect(result.current.error).toBeInstanceOf(api.ApiError);
  });

  it('should refresh user data when refreshUser is called', async () => {
    vi.mocked(api.getMe).mockResolvedValue(mockUserProfile);

    const { result } = renderHook(() => useUser());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(api.getMe).toHaveBeenCalledTimes(1);

    // Call refreshUser
    act(() => {
      result.current.refreshUser();
    });

    await waitFor(() => {
      expect(api.getMe).toHaveBeenCalledTimes(2);
    });
  });

  it('keeps showing the loaded user while a refresh is in flight', async () => {
    vi.mocked(api.getMe).mockResolvedValueOnce(mockUserProfile);
    const { result } = renderHook(() => useUser());
    await waitFor(() => expect(result.current.user).toEqual(mockUserProfile));

    let finishRefresh: (profile: UserProfile) => void = () => undefined;
    vi.mocked(api.getMe).mockReturnValueOnce(
      new Promise((resolve) => {
        finishRefresh = resolve;
      })
    );
    act(() => {
      void result.current.refreshUser();
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.user).toEqual(mockUserProfile);

    const refreshed: UserProfile = { ...mockUserProfile, displayName: 'New Name' };
    await act(async () => finishRefresh(refreshed));
    expect(result.current.user).toEqual(refreshed);
  });

  it('keeps the loaded user when a refresh fails', async () => {
    vi.mocked(api.getMe).mockResolvedValueOnce(mockUserProfile);
    const { result } = renderHook(() => useUser());
    await waitFor(() => expect(result.current.user).toEqual(mockUserProfile));

    const apiError = new api.ApiError('Request timeout');
    vi.mocked(api.getMe).mockRejectedValueOnce(apiError);
    await act(async () => {
      await result.current.refreshUser();
    });

    expect(result.current.user).toEqual(mockUserProfile);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBe(apiError);
  });

  it('should clear errors when clearError is called', async () => {
    const apiError = new api.ApiError('Failed to fetch user', 500, 'correlation-id');
    vi.mocked(api.getMe).mockRejectedValue(apiError);

    const { result } = renderHook(() => useUser());

    await waitFor(() => {
      expect(result.current.error).toBeDefined();
    });

    // Clear the error
    act(() => {
      result.current.clearError();
    });

    expect(result.current.error).toBeNull();
  });
});
