Pod::Spec.new do |s|
  s.name           = 'HardwareKeys'
  s.version        = '0.1.0'
  s.summary        = 'Reports Command-Return on a hardware keyboard.'
  s.description    = 'A key command on the root view controller, sent to JavaScript as an event.'
  s.license        = 'Apache-2.0'
  s.author         = 'Traycer'
  s.homepage       = 'https://github.com/traycerai/traycer'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: 'https://github.com/traycerai/traycer.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,swift}'
end
