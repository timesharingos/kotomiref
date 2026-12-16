import { useState, useEffect, useRef } from 'react'
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Button,
  Box,
  Typography,
  Autocomplete
} from '@mui/material'
import { toast } from 'react-toastify'

interface Author {
  id: string
  name: string
}

interface Affiliation {
  id: string
  name: string
}

interface Signature {
  id?: string
  authorId: string
  affiliationId: string
  name: string
  order: number
}

interface SignatureDialogProps {
  open: boolean
  mode: 'add' | 'edit'
  signature: Signature | null
  currentSignatureCount: number
  authors: Author[]
  affiliations: Affiliation[]
  onClose: () => void
  onSave: (data: Signature) => Promise<void>
  onQuickAddAuthor?: () => void
  onQuickAddAffiliation?: () => void
}

function SignatureDialog({
  open,
  mode,
  signature,
  currentSignatureCount,
  authors,
  affiliations,
  onClose,
  onSave,
  onQuickAddAuthor,
  onQuickAddAffiliation
}: SignatureDialogProps) {
  const [authorId, setAuthorId] = useState<string | null>(null)
  const [affiliationId, setAffiliationId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const authorSelectRef = useRef<HTMLInputElement>(null)

  // Initialize state from props
  useEffect(() => {
    if (!open) return

    const initializeForm = async () => {
      if (mode === 'edit' && signature) {
        setAuthorId(signature.authorId)
        setAffiliationId(signature.affiliationId)
        setName(signature.name)
      } else {
        setAuthorId(null)
        setAffiliationId(null)
        setName('')
      }
    }

    initializeForm()
  }, [open, mode, signature])

  // Focus management
  useEffect(() => {
    if (open) {
      const timer = setTimeout(() => {
        authorSelectRef.current?.focus()
      }, 100)
      return () => clearTimeout(timer)
    }
  }, [open])

  const handleSave = () => {
    if (!authorId) {
      toast.error('Please select an author')
      return
    }
    if (!affiliationId) {
      toast.error('Please select an affiliation')
      return
    }

    const authorName = authors.find(a => a.id === authorId)?.name || ''
    const finalName = name.trim() || authorName
    if (!finalName) {
      toast.error('Please enter a signature name')
      return
    }

    const order = signature?.order ?? currentSignatureCount + 1

    onSave({
      id: signature?.id,
      name: finalName,
      authorId,
      affiliationId,
      order
    })
  }

  const handleCancel = () => {
    onClose()
  }

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        {mode === 'add' ? 'Add Signature' : 'Edit Signature'}
      </DialogTitle>
      <DialogContent>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 2 }}>
          <Typography variant="body2" color="text.secondary">
            A signature is an author name plus an affiliation. The same author can have multiple signatures across versions or databases.
          </Typography>

          {/* Author Selection */}
          <Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
              <Typography variant="subtitle2">Author *</Typography>
              {onQuickAddAuthor && (
                <Button size="small" onClick={onQuickAddAuthor}>
                  Quick Add
                </Button>
              )}
            </Box>
            <Autocomplete
              options={authors}
              getOptionLabel={(option) => option.name}
              value={authors.find(a => a.id === authorId) || null}
              onChange={(_event, newValue) => {
                const previousAuthorName = authors.find(a => a.id === authorId)?.name
                if (!name.trim() || name === previousAuthorName) {
                  setName(newValue?.name || '')
                }
                setAuthorId(newValue?.id || null)
              }}
              renderInput={(params) => (
                <TextField
                  {...params}
                  inputRef={authorSelectRef}
                  placeholder="Select an author"
                  required
                />
              )}
            />
          </Box>

          {/* Affiliation Selection */}
          <Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
              <Typography variant="subtitle2">Affiliation *</Typography>
              {onQuickAddAffiliation && (
                <Button size="small" onClick={onQuickAddAffiliation}>
                  Quick Add
                </Button>
              )}
            </Box>
            <Autocomplete
              options={affiliations}
              getOptionLabel={(option) => option.name}
              value={affiliations.find(a => a.id === affiliationId) || null}
              onChange={(_event, newValue) => {
                setAffiliationId(newValue?.id || null)
              }}
              renderInput={(params) => (
                <TextField
                  {...params}
                  placeholder="Select an affiliation"
                  required
                />
              )}
            />
          </Box>

          {/* Signature Name: the name as written on this profile */}
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>
              Signature Name (as written)
            </Typography>
            <TextField
              fullWidth
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              helperText="Keep the author's name as written in this profile; use a different signature when the name or affiliation changes."
            />
          </Box>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={handleCancel}>Cancel</Button>
        <Button onClick={handleSave} variant="contained" color="primary">
          {mode === 'add' ? 'Add' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

export default SignatureDialog
