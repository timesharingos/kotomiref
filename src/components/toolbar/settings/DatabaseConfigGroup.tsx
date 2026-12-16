import { useEffect, useState } from 'react'
import { Button, Typography } from '@mui/material'
import { useNavigate } from 'react-router'
import SettingGroup from './SettingGroup'
import SettingEntry from './SettingEntry'

function DatabaseConfigGroup() {
  const navigate = useNavigate()
  const [stateVersion, setStateVersion] = useState<string | null>(null)
  const [loadingStateVersion, setLoadingStateVersion] = useState(true)

  useEffect(() => {
    // The database is opened by config.initOnly() after the renderer mounts,
    // so retry briefly instead of treating an early null as unavailable.
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0

    const loadStateVersion = async () => {
      try {
        const version = await window.data.getStateVersion()
        if (cancelled) return
        if (version) {
          setStateVersion(version)
          setLoadingStateVersion(false)
          return
        }
      } catch (e) {
        console.error('Failed to get state version:', e)
      }

      if (attempts < 20) {
        attempts += 1
        timer = setTimeout(loadStateVersion, 250)
      } else if (!cancelled) {
        setLoadingStateVersion(false)
      }
    }

    loadStateVersion()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [])

  return (
    <SettingGroup title="Database Configuration">
      <SettingEntry
        label="Data Model State Version"
        action={
          <Typography
            variant="body2"
            color="text.secondary"
            data-testid="db-state-version"
          >
            {loadingStateVersion ? 'Loading...' : (stateVersion ?? 'Unavailable')}
          </Typography>
        }
      />
      <SettingEntry
        label="Database Configuration"
        action={
          <Button variant="text" onClick={() => navigate('/config')}>
            Configure
          </Button>
        }
      />
    </SettingGroup>
  )
}

export default DatabaseConfigGroup
