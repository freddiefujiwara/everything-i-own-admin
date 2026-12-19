import { afterEach, describe, expect, it, vi } from 'vitest'
import { getModelContext, registerWebMcpTools } from '../../src/webmcp.js'

const fakeContext = () => {
  const calls = []
  return {
    calls,
    registerTool: vi.fn((tool, options) => {
      calls.push({ tool, options })
    })
  }
}

const tools = [
  { name: 'a', execute: async () => ({}) },
  { name: 'b', execute: async () => ({}) }
]

describe('webmcp helper', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    delete document.modelContext
  })

  it('does nothing when WebMCP is not supported', () => {
    expect(getModelContext()).toBeNull()
    expect(getModelContext(null)).toBeNull()
    expect(getModelContext({ navigator: { modelContext: {} } })).toBeNull()
    expect(registerWebMcpTools(tools)).toBeNull()
    expect(registerWebMcpTools(tools, { scope: {} })).toBeNull()
  })

  it('prefers document.modelContext over navigator.modelContext', () => {
    const fromDocument = fakeContext()
    const fromNavigator = fakeContext()
    const scope = {
      document: { modelContext: fromDocument },
      navigator: { modelContext: fromNavigator }
    }
    expect(getModelContext(scope)).toBe(fromDocument)
    registerWebMcpTools(tools, { scope })
    expect(fromDocument.registerTool).toHaveBeenCalledTimes(2)
    expect(fromNavigator.registerTool).not.toHaveBeenCalled()
  })

  it('falls back to navigator.modelContext', () => {
    const fromNavigator = fakeContext()
    expect(getModelContext({ navigator: { modelContext: fromNavigator } })).toBe(fromNavigator)
  })

  it('uses the global document by default', () => {
    const context = fakeContext()
    document.modelContext = context
    expect(registerWebMcpTools(tools)).toBeInstanceOf(AbortController)
    expect(context.calls.map((call) => call.tool.name)).toEqual(['a', 'b'])
  })

  it('registers every tool with one abort signal and unregisters on abort', () => {
    const context = fakeContext()
    const controller = registerWebMcpTools(tools, { scope: { document: { modelContext: context } } })
    const signals = context.calls.map((call) => call.options.signal)
    expect(signals[0]).toBe(signals[1])
    expect(signals[0].aborted).toBe(false)
    controller.abort()
    expect(signals[0].aborted).toBe(true)
  })

  it('follows an outer signal', () => {
    const context = fakeContext()
    const scope = { document: { modelContext: context } }
    const outer = new AbortController()
    const controller = registerWebMcpTools(tools, { scope, signal: outer.signal })
    expect(controller.signal.aborted).toBe(false)
    outer.abort()
    expect(controller.signal.aborted).toBe(true)

    const already = new AbortController()
    already.abort()
    expect(registerWebMcpTools(tools, { scope, signal: already.signal }).signal.aborted).toBe(true)
  })

  it('keeps going when one tool fails to register', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const context = {
      registerTool: vi.fn()
        .mockImplementationOnce(() => { throw new Error('sync'); })
        .mockImplementationOnce(() => Promise.reject(new Error('async')))
        .mockImplementationOnce(() => Promise.resolve())
    }
    registerWebMcpTools([...tools, { name: 'c' }], { scope: { document: { modelContext: context } } })
    await Promise.resolve()
    await Promise.resolve()
    expect(context.registerTool).toHaveBeenCalledTimes(3)
    expect(warn).toHaveBeenCalledTimes(2)
  })
})
