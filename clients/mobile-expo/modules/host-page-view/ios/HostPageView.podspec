Pod::Spec.new do |s|
  s.name           = 'HostPageView'
  s.version        = '0.1.0'
  s.summary        = 'Opens a page a computer serves on its own localhost.'
  s.description    = 'A web view whose loopback traffic goes through an in-app proxy.'
  s.license        = 'Apache-2.0'
  s.author         = 'Traycer'
  s.homepage       = 'https://github.com/traycerai/traycer'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: 'https://github.com/traycerai/traycer.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,swift}'
end
